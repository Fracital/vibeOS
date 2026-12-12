#!/usr/bin/env node
// Page responsiveness with several Win32 HLE sessions open, with each session on the
// page thread (?hleWorker=0) and in its own worker (src/dom/win32SessionWorker.ts).
//
// Per mode it opens the apps one after another through window.vibeosApps.open and
// records, in the page:
//   - time to first window per app (launch to the first visible .w32-window)
//   - over a steady window with every app open: main-thread long tasks (count, total,
//     max), animation frame interval p50/p95/max
//   - typing: 30 keys into the Notepad edit control, event timeStamp to the first
//     animation frame after the edit's input event (p50/p95/max)
//   - dragging: the second app's window moved 80 steps by its title bar, pointermove
//     timeStamp to the next frame (p50/p95/max) and frame intervals during the drag
// The vite HMR socket is stubbed so other agents' edits cannot reload the page.
//
// Usage: node tooling/probe-hle-session-workers.mjs [base url] [--modes=main,worker]
//   [--apps=win2k-notepad,win2k-winmine,winxp-pinball] [--rounds=1] [--json=out.json]
//   [--cdp-port=9493]

import { writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://127.0.0.1:4321/').replace(/\/?$/, '/');
const modes = argValue('modes', 'main,worker').split(',');
const apps = argValue('apps', 'win2k-notepad,win2k-winmine,winxp-pinball').split(',');
const rounds = Number(argValue('rounds', '1'));
const cdpPort = Number(argValue('cdp-port', '9493'));

const stubHmr = `(() => {
	const Real = window.WebSocket;
	window.WebSocket = function (url, protocols) {
		if (String(url).includes('vite-hmr') || /[?&]token=/.test(String(url))) {
			const fake = new EventTarget();
			fake.readyState = 0;
			fake.send = () => {};
			fake.close = () => {};
			return fake;
		}
		return new Real(url, protocols);
	};
	window.WebSocket.prototype = Real.prototype;
	Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
	try { localStorage.setItem('vibeos.welcome.showOnBoot.v1', 'false'); } catch {}
})();`;

const installMeter = `(() => {
	const m = { frames: [], longTasks: [], keyLat: [], moveLat: [], recording: false, phase: 'idle', ph: {} };
	const bucket = () => (m.ph[m.phase] ??= { frames: [], longTasks: [], longAt: [] });
	let last = performance.now();
	const pendingKeys = [];
	const pendingMoves = [];
	const loop = (t) => {
		if (m.recording) m.frames.push(t - last);
		bucket().frames.push(t - last);
		last = t;
		while (pendingKeys.length) m.keyLat.push(t - pendingKeys.shift());
		while (pendingMoves.length) m.moveLat.push(t - pendingMoves.shift());
		requestAnimationFrame(loop);
	};
	requestAnimationFrame(loop);
	new PerformanceObserver((list) => {
		for (const e of list.getEntries()) {
			bucket().longTasks.push(e.duration);
			bucket().longAt.push(Math.round(e.startTime));
			if (m.recording) m.longTasks.push(e.duration);
		}
	}).observe({ entryTypes: ['longtask'] });
	let keyStamp = 0;
	document.addEventListener('keydown', (ev) => { keyStamp = ev.timeStamp; }, true);
	document.addEventListener('input', () => { if (keyStamp) { pendingKeys.push(keyStamp); keyStamp = 0; } }, true);
	document.addEventListener('pointermove', (ev) => { if (m.dragging) pendingMoves.push(ev.timeStamp); }, true);
	window.__hleMeter = m;
})();`;

// resolves with ms from launch to the first visible guest window of a new session
const launchAndWait = (appId) => `(async () => {
	const before = new Set(document.querySelectorAll('.vo-win32-runner'));
	const t0 = performance.now();
	window.vibeosApps.open(${JSON.stringify(appId)});
	return await new Promise((resolve) => {
		const check = () => {
			const roots = [...document.querySelectorAll('.vo-win32-runner')].filter((r) => !before.has(r));
			for (const r of roots) {
				const w = [...r.querySelectorAll('.w32-window')].find((n) => n.getClientRects().length && n.offsetWidth > 20);
				if (w) return resolve(Math.round(performance.now() - t0));
				const err = r.textContent.match(/exited with code|Failed to launch|runtime error/);
				if (err) return resolve('error: ' + r.textContent.slice(0, 300));
			}
			if (performance.now() - t0 > 60000) return resolve(null);
			requestAnimationFrame(check);
		};
		check();
	});
})()`;

const pct = (arr, p) => {
	if (!arr.length) return null;
	const s = [...arr].sort((a, b) => a - b);
	return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] * 10) / 10;
};
const sum = (arr) => Math.round(arr.reduce((a, b) => a + b, 0));

async function runMode(mode, round) {
	const browser = await launchBrowser(cdpPort + round * 4 + (mode === 'worker' ? 1 : 0), `hlew-${mode}`);
	const page = await openPage(browser.endpoint, { width: 1600, height: 1000 });
	const out = { mode, round, load: loadavg()[0], ttfw: {} };
	try {
		await page.send('Page.addScriptToEvaluateOnNewDocument', { source: stubHmr });
		await page.goto(base + (mode === 'main' ? '?hleWorker=0' : ''));
		await page.waitFor('!!window.vibeosApps && !!document.querySelector(".vo-panel")', 'desktop', 120000);
		await pause(3000);
		await page.eval(installMeter);
		await page.eval("window.__hleMeter.phase = 'launch'");
		for (const app of apps) {
			out.ttfw[app] = await page.eval(launchAndWait(app));
			await pause(500);
		}
		await pause(2000);
		await page.eval("window.__hleMeter.phase = 'steady'");
		await pause(2000);
		await page.eval('window.__hleMeter.recording = true');
		await pause(4000);
		// typing into Notepad's edit control
		const edit = await page.center('.vo-win32-runner textarea.w32-edit, .vo-win32-runner textarea');
		if (edit) {
			await page.click(edit.x, edit.y);
			// the embedded window takes focus on pointerdown; put the caret in the edit itself
			await page.eval(`document.querySelector('.vo-win32-runner textarea').focus()`);
			for (let i = 0; i < 30; i++) {
				await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65 });
				await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
				await pause(60);
			}
		}
		// dragging the second app's window by its title bar
		const dragApp = apps[1];
		const bar = await page.center(`[data-app-id="${dragApp}"] .vo-titlebar`);
		const frameStart = await page.eval('window.__hleMeter.frames.length');
		if (bar) {
			await page.eval('window.__hleMeter.dragging = true');
			await page.mouse('mouseMoved', bar.x, bar.y, 'none', 0);
			await page.mouse('mousePressed', bar.x, bar.y);
			for (let i = 1; i <= 80; i++) {
				await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bar.x + i * 3, y: bar.y + i * 2, button: 'left', buttons: 1 });
				await pause(16);
			}
			await page.mouse('mouseReleased', bar.x + 240, bar.y + 160);
			await page.eval('window.__hleMeter.dragging = false');
		}
		await pause(1000);
		const m = await page.eval('(() => { const m = window.__hleMeter; m.recording = false; return m; })()');
		const dragFrames = m.frames.slice(frameStart);
		const L = m.ph.launch ?? { frames: [], longTasks: [], longAt: [] };
		out.launch = {
			seconds: Math.round(sum(L.frames) / 100) / 10,
			longTasks: { count: L.longTasks.length, totalMs: sum(L.longTasks), maxMs: pct(L.longTasks, 100) },
			frames: { p50: pct(L.frames, 50), p95: pct(L.frames, 95), max: pct(L.frames, 100), over50ms: L.frames.filter((f) => f > 50).length },
		};
		out.steadyLongTaskAt = (m.ph.steady?.longAt ?? []).slice(0, 10);
		Object.assign(out, {
			seconds: Math.round(sum(m.frames) / 100) / 10,
			longTasks: { count: m.longTasks.length, totalMs: sum(m.longTasks), maxMs: pct(m.longTasks, 100) },
			frames: { n: m.frames.length, p50: pct(m.frames, 50), p95: pct(m.frames, 95), max: pct(m.frames, 100) },
			keyToPaint: { n: m.keyLat.length, p50: pct(m.keyLat, 50), p95: pct(m.keyLat, 95), max: pct(m.keyLat, 100) },
			dragMoveToPaint: { n: m.moveLat.length, p50: pct(m.moveLat, 50), p95: pct(m.moveLat, 95), max: pct(m.moveLat, 100) },
			dragFrames: { n: dragFrames.length, p50: pct(dragFrames, 50), p95: pct(dragFrames, 95), max: pct(dragFrames, 100) },
			typed: await page.eval(`(document.querySelector('.vo-win32-runner textarea') || {}).value?.length ?? 0`),
			sessionWorkers: page.console.filter((l) => l.includes('runs in its own worker')).length,
			workerLoads: page.console.filter((l) => l.includes('loaded in its worker')),
			errors: page.errors.slice(0, 5),
		});
	} finally {
		await page.close();
		await browser.close();
	}
	return out;
}

const results = [];
for (let r = 0; r < rounds; r++) {
	// rotate the order each round so neither mode always runs on a warmer cache
	const order = r % 2 === 0 ? modes : [...modes].reverse();
	for (const mode of order) {
		const res = await runMode(mode, r);
		results.push(res);
		console.log(JSON.stringify(res));
	}
}
const json = argValue('json', '');
if (json) writeFileSync(json, JSON.stringify(results, null, 2));
