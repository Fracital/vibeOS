#!/usr/bin/env node
// Chromium profile of the real explorer.exe desktop sessions (openRealExplorerDesktop
// in src/dom/win32Runner.ts) as they open from the applications menu.
//
// For each profile it opens <profile>-hle-desktop through window.vibeosApps.open (the
// Windows Desktops > HLE Sessions entries, win95 to winxp), then
// reports:
//   - the vibeos-explorer:<profile>:<phase> marks (kernel, prefix, ntkernel, exe,
//     bundle, first-window) relative to the launch
//   - a steady state window: frame interval p50/p95/max, long tasks, DOM mutation
//     records per frame, and the functions with the most self time (CDP sampling
//     profiler) grouped by source file
//   - input to visual: a click on the Start button, time from pointerdown to the
//     first DOM mutation and to the next animation frame after it
//   - page exceptions and [win32-fallback] console lines
//
// The vite HMR socket is stubbed so other agents' edits cannot reload the page
// mid-measurement.
//
// Usage: node tooling/probe-hle-desktop-browser.mjs [base url] [--profiles=win7,winxp]
//   [--idle-ms=3000] [--json=out.json] [--shots=dir] [--cdp-port=9481]

import { writeFileSync } from 'node:fs';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://127.0.0.1:4321/').replace(/\/?$/, '/');
const profiles = argValue('profiles', 'win95,winnt4,win98,winme,win2k,winxp').split(',');
const idleMs = Number(argValue('idle-ms', '3000'));
const cdpPort = Number(argValue('cdp-port', '9481'));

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

// installs frame, mutation and long task counters in the page
const installMeter = `(() => {
	const m = { frames: [], mutations: 0, longTasks: [], clickAt: 0, firstMutationAfterClick: 0, frameAfterMutation: 0 };
	let last = performance.now();
	const loop = (t) => {
		m.frames.push(t - last);
		last = t;
		if (m.firstMutationAfterClick && !m.frameAfterMutation) m.frameAfterMutation = performance.now();
		if (!m.stop) requestAnimationFrame(loop);
	};
	requestAnimationFrame(loop);
	new MutationObserver((recs) => {
		m.mutations += recs.length;
		if (m.clickAt && !m.firstMutationAfterClick) m.firstMutationAfterClick = performance.now();
	}).observe(document.body, { subtree: true, attributes: true, childList: true, characterData: true });
	try {
		new PerformanceObserver((list) => {
			for (const e of list.getEntries()) m.longTasks.push(Math.round(e.duration));
		}).observe({ type: 'longtask' });
	} catch {}
	document.addEventListener('pointerdown', () => { m.clickAt = performance.now(); m.firstMutationAfterClick = 0; m.frameAfterMutation = 0; }, true);
	window.__hleMeter = m;
	return true;
})()`;

const readMeter = `(() => {
	const m = window.__hleMeter;
	const f = m.frames.slice(1).sort((a, b) => a - b);
	const pick = (p) => f.length ? +f[Math.min(f.length - 1, Math.floor(p * f.length))].toFixed(1) : null;
	const r = { frames: f.length, p50: pick(0.5), p95: pick(0.95), max: f.length ? +f[f.length - 1].toFixed(1) : null,
		mutationsPerFrame: f.length ? +(m.mutations / f.length).toFixed(1) : null, longTasks: m.longTasks.slice(0, 20) };
	m.frames = []; m.mutations = 0; m.longTasks = [];
	return r;
})()`;

// self time per function, with native frames (getBoundingClientRect, OPFS calls)
// charged to the nearest caller that has a source file, plus totals per file
function topFunctions(profile, n = 20) {
	const byId = new Map(profile.nodes.map((node) => [node.id, node]));
	const parent = new Map();
	for (const node of profile.nodes) for (const c of node.children ?? []) parent.set(c, node.id);
	const fileOf = (cf) => (cf.url ? cf.url.replace(/^.*\//, '').replace(/\?.*$/, '') : '');
	const dt = profile.timeDeltas;
	const counts = new Map();
	for (let i = 0; i < profile.samples.length; i++) {
		counts.set(profile.samples[i], (counts.get(profile.samples[i]) ?? 0) + (dt[i] ?? 0));
	}
	const self = new Map();
	const files = new Map();
	let total = 0;
	let idle = 0;
	for (const [id, us] of counts) {
		const node = byId.get(id);
		const cf = node.callFrame;
		total += us;
		if (cf.functionName === '(idle)' || cf.functionName === '(program)') {
			idle += us;
			continue;
		}
		let key = `${cf.functionName || '(anon)'}`;
		let file = fileOf(cf);
		if (!file) {
			let up = parent.get(id);
			while (up !== undefined && !fileOf(byId.get(up).callFrame)) up = parent.get(up);
			if (up !== undefined) {
				const ucf = byId.get(up).callFrame;
				file = fileOf(ucf);
				key += ` < ${ucf.functionName || '(anon)'} ${file}:${ucf.lineNumber + 1}`;
			}
		} else {
			key += ` ${file}:${cf.lineNumber + 1}`;
		}
		self.set(key, (self.get(key) ?? 0) + us);
		files.set(file || '(native)', (files.get(file || '(native)') ?? 0) + us);
	}
	const fmt = (entries) => entries.sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, us]) => `${(us / 1000).toFixed(1)}ms ${k}`);
	return {
		totalMs: +(total / 1000).toFixed(0),
		busyMs: +((total - idle) / 1000).toFixed(0),
		files: fmt([...files.entries()]).slice(0, 12),
		top: fmt([...self.entries()]),
	};
}

const browser = await launchBrowser(cdpPort, 'hle-desktop');
const results = [];
try {
	for (const profile of profiles) {
		const page = await openPage(browser.endpoint, { width: 1280, height: 800 });
		await page.send('Page.addScriptToEvaluateOnNewDocument', { source: stubHmr });
		await page.send('Profiler.enable');
		const out = { profile };
		try {
			await page.goto(base);
			await page.waitFor('!!window.vibeosApps && !!document.querySelector(".vo-panel")', 'desktop', 120000);
			await pause(1500);
			await page.eval(installMeter);
			await page.eval(readMeter);
			// the desktop without the session, so the session's own cost can be told apart
			await page.send('Profiler.setSamplingInterval', { interval: 200 });
			await page.send('Profiler.start');
			await pause(idleMs);
			const preProfile = (await page.send('Profiler.stop')).profile;
			out.pre = { ...(await page.eval(readMeter)), cpu: topFunctions(preProfile, 10) };
			// --trace-fs: time every call on the vibe kernel fs the session boots from
			if (args.includes('--trace-fs')) {
				await page.eval(`(async () => {
					const url = performance.getEntriesByType('resource').map((e) => e.name).find((u) => u.includes('/src/dom/kernel.ts')) ?? '/src/dom/kernel.ts';
					const k = await (await import(url)).getKernel();
					const fs = k.fs;
					const t = (window.__fsTrace = { calls: {}, ms: {}, slow: [] });
					for (const name of ['exists', 'mkdir', 'readFile', 'readFileBytes', 'writeFile', 'writeFileBytes', 'readdir', 'stat']) {
						const orig = fs[name];
						if (typeof orig !== 'function') continue;
						fs[name] = async function (...a) {
							const t0 = performance.now();
							try { return await orig.apply(this, a); } finally {
								const d = performance.now() - t0;
								t.calls[name] = (t.calls[name] ?? 0) + 1;
								t.ms[name] = (t.ms[name] ?? 0) + d;
								if (d > 30 && t.slow.length < 30) t.slow.push(name + ' ' + String(a[0]).slice(0, 90) + ' ' + Math.round(d));
							}
						};
					}
					return true;
				})()`);
			}
			await page.send('Profiler.start');
			const t0 = await page.eval(`(performance.clearMarks(), window.vibeosApps.open('${profile}-hle-desktop'), performance.now())`);
			const marks = await page.waitFor(
				`(() => { const m = performance.getEntriesByType('mark').filter(e => e.name.startsWith('vibeos-explorer:${profile}:'));
					return m.some(e => e.name.endsWith(':first-window')) ? m.map(e => [e.name.split(':')[2], Math.round(e.startTime - ${t0})]) : null; })()`,
				'first window',
				60000,
			).catch(async (err) => {
				out.error = String(err.message).slice(0, 300);
				return page.eval(`performance.getEntriesByType('mark').filter(e => e.name.startsWith('vibeos-explorer:${profile}:')).map(e => [e.name.split(':')[2], Math.round(e.startTime - ${t0})])`);
			});
			out.marks = Object.fromEntries(marks);
			if (args.includes('--trace-fs')) out.fsTrace = await page.eval('window.__fsTrace');
			out.bootCpu = topFunctions((await page.send('Profiler.stop')).profile, 30);
			out.boot = await page.eval(readMeter);
			// let boot settle, then measure an idle desktop
			await pause(1500);
			await page.eval(readMeter);
			await page.send('Profiler.setSamplingInterval', { interval: 200 });
			await page.send('Profiler.start');
			await pause(idleMs);
			const idleProfile = (await page.send('Profiler.stop')).profile;
			out.idle = { ...(await page.eval(readMeter)), cpu: topFunctions(idleProfile, 15) };

			// input to visual: the Start button
			const start = await page.center('.w32-shell-start-btn');
			if (start) {
				await page.send('Profiler.start');
				await page.click(start.x, start.y);
				await pause(1500);
				const clickProfile = (await page.send('Profiler.stop')).profile;
				out.startClick = await page.eval(`(() => { const m = window.__hleMeter; return {
					toMutationMs: m.firstMutationAfterClick ? +(m.firstMutationAfterClick - m.clickAt).toFixed(1) : null,
					toFrameMs: m.frameAfterMutation ? +(m.frameAfterMutation - m.clickAt).toFixed(1) : null }; })()`);
				out.startClick.meter = await page.eval(readMeter);
				out.startClick.cpu = topFunctions(clickProfile, 12);
				await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
				await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
			} else {
				out.startClick = null;
			}
			const shots = argValue('shots', '');
			if (shots) {
				out.shot = `${shots}/hle-desktop-${profile}.png`;
				await page.screenshot(out.shot);
			}
		} catch (err) {
			out.error = String(err?.message ?? err).slice(0, 300);
		}
		out.exceptions = page.errors.slice(0, 10).map((e) => String(e).slice(0, 300));
		out.fallbacks = [...new Set(page.console.filter((c) => c.includes('[win32-fallback]')).map((c) => c.slice(0, 160)))];
		results.push(out);
		const i = out.idle;
		console.log(
			`${profile.padEnd(7)} ${JSON.stringify(out.marks ?? {})}` +
				(out.pre ? ` | pre busy ${out.pre.cpu.busyMs}/${out.pre.cpu.totalMs}` : '') + (i ? ` | idle frame p50 ${i.p50} p95 ${i.p95} max ${i.max} mut/frame ${i.mutationsPerFrame} busy ${i.cpu.busyMs}/${i.cpu.totalMs} ms` : '') +
				(out.startClick ? ` | start click mutation ${out.startClick.toMutationMs} frame ${out.startClick.toFrameMs}` : ' | no start button') +
				(out.error ? ` | ERROR ${out.error}` : '') +
				` | exceptions ${out.exceptions.length} fallbacks ${out.fallbacks.length}`,
		);
		await page.close();
	}
} finally {
	await browser.close();
}
const jsonPath = argValue('json', '');
if (jsonPath) writeFileSync(jsonPath, JSON.stringify(results, null, 1));
