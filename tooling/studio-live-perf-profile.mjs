#!/usr/bin/env node
// Live browser CDP performance profiler for https://roblox.in.net/studiowin.
// Measures real boot/resume, idle rAF FPS & guest MIPS, mouse move/click
// responsiveness & event-to-pixel latency, and viewport resize end-to-end cost.
//
// Usage:
//   /home/dev/.local/opt/node/bin/node tooling/studio-live-perf-profile.mjs [--url=https://roblox.in.net/studiowin] [--port=9337] [--json=path]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const arg = (name, def) => {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : def;
};

const targetUrl = arg('url', 'https://roblox.in.net/studiowin');
const port = Number(arg('port', '9337'));
const jsonOut = arg('json', '');

// Keep Chrome profile on disk (not /tmp tmpfs) per cdp-browser.mjs guidance
if (!process.env.VIBEOS_CHROME_PROFILE_DIR) {
	process.env.VIBEOS_CHROME_PROFILE_DIR = '/home/dev/.cache/vibebox/chrome-profiles';
}

const browser = await launchBrowser(port, 'studio-perf');
let page;
try {
	page = await openPage(browser.endpoint, { width: 1280, height: 760 });
	const evalJson = async (expr) => {
		const res = await page.send('Runtime.evaluate', {
			expression: expr,
			awaitPromise: true,
			returnByValue: true,
		});
		if (res.exceptionDetails) {
			throw new Error(`Eval error: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
		}
		return res.result?.value;
	};

	const tNav0 = performance.now();
	await page.send('Page.navigate', { url: targetUrl });

	// Wait for __RBX_STUDIO_RUNTIME__.stage === 'running'
	let diag = null;
	const bootDeadline = performance.now() + 60_000;
	while (performance.now() < bootDeadline) {
		diag = await evalJson('window.__RBX_STUDIO_RUNTIME__ || null');
		if (diag && (diag.stage === 'running' || diag.stage === 'error')) break;
		await pause(100);
	}
	const navToRunningMs = performance.now() - tNav0;
	if (!diag || diag.stage !== 'running') {
		throw new Error(`Studio failed to reach running stage: ${JSON.stringify(diag)}`);
	}

	// Wait up to 8s for initial resize + first paint to settle
	const tSettle0 = performance.now();
	let firstFbAt = null;
	const initialFb = diag.framebufferUpdates || 0;
	while (performance.now() - tSettle0 < 8000) {
		const st = await evalJson(`({
			diag: window.__RBX_STUDIO_RUNTIME__,
			dbg: window.__vibeWin32Debug || null,
		})`);
		if (firstFbAt === null && st.diag.framebufferUpdates > initialFb) {
			firstFbAt = performance.now() - tSettle0;
		}
		if (st.dbg?.waitingForMessage && st.diag.lastResize && performance.now() - tSettle0 > 800) {
			break;
		}
		await pause(100);
	}
	const postRunningSettleMs = performance.now() - tSettle0;

	const bootSnapshot = await evalJson(`(() => {
		const d = window.__RBX_STUDIO_RUNTIME__;
		const dbg = window.__vibeWin32Debug || null;
		const canvases = [...document.querySelectorAll('canvas')].map((c) => {
			const r = c.getBoundingClientRect();
			return {
				cls: c.className,
				w: c.width,
				h: c.height,
				cssW: Math.round(r.width),
				cssH: Math.round(r.height),
				stretched: c.width > 0 && c.height > 0 && (Math.abs(Math.round(r.width) - c.width) > 2 || Math.abs(Math.round(r.height) - c.height) > 2),
			};
		});
		return {
			buildId: d.buildId,
			decodeMs: d.decodeMs,
			resumeMs: d.resumeMs,
			osWasmLoaded: d.osWasmLoaded,
			osWasmTotal: d.osWasmTotal,
			windowCount: d.windowCount,
			visibleWindowCount: d.visibleWindowCount,
			framebufferUpdates: d.framebufferUpdates,
			lastResize: d.lastResize,
			dbg,
			canvases,
		};
	})()`);

	// ---- PHASE 2: Idle steady-state rAF FPS & guest MIPS over 2.5s ----
	const idleMetrics = await evalJson(`new Promise((resolve) => {
		const d = window.__RBX_STUDIO_RUNTIME__;
		const dbg0 = window.__vibeWin32Debug || {};
		const fb0 = d.framebufferUpdates || 0;
		const insns0 = dbg0.totalInsns || d.instructions || 0;
		const frames0 = dbg0.frame || 0;
		const deltas = [];
		let last = performance.now();
		const start = last;
		let waitingSamples = 0;
		let totalSamples = 0;
		function step(now) {
			deltas.push(now - last);
			last = now;
			totalSamples++;
			if (window.__vibeWin32Debug?.waitingForMessage) waitingSamples++;
			if (now - start >= 2500) {
				const totalMs = now - start;
				const dbg1 = window.__vibeWin32Debug || {};
				const fb1 = d.framebufferUpdates || 0;
				const insns1 = dbg1.totalInsns || d.instructions || 0;
				const frames1 = dbg1.frame || 0;
				const sorted = [...deltas].sort((a, b) => a - b);
				const avg = deltas.reduce((a, b) => a + b, 0) / Math.max(1, deltas.length);
				resolve({
					durationMs: Number(totalMs.toFixed(1)),
					rafCount: deltas.length,
					rafFps: Number((deltas.length / (totalMs / 1000)).toFixed(1)),
					avgRafMs: Number(avg.toFixed(2)),
					p50RafMs: Number((sorted[Math.floor(sorted.length * 0.5)] || 0).toFixed(2)),
					p95RafMs: Number((sorted[Math.floor(sorted.length * 0.95)] || 0).toFixed(2)),
					maxRafMs: Number((sorted[sorted.length - 1] || 0).toFixed(2)),
					longFramesOver50ms: deltas.filter((x) => x > 50).length,
					guestFrames: frames1 - frames0,
					guestInsns: insns1 - insns0,
					guestMips: Number((((insns1 - insns0) / 1e6) / (totalMs / 1000)).toFixed(2)),
					fbUpdates: fb1 - fb0,
					waitingRatio: Number((waitingSamples / Math.max(1, totalSamples)).toFixed(2)),
					lastDbg: dbg1,
				});
				return;
			}
			requestAnimationFrame(step);
		}
		requestAnimationFrame(step);
	})`);

	// ---- PHASE 3: Mouse move & click responsiveness ----
	// Measure single mouse move + 20-event mouse sweep + click via CDP Input.dispatchMouseEvent
	const measureMouseSweep = async () => {
		// Install in-page probe to observe rAF stalls, framebufferUpdates, and guest insns during sweep
		await evalJson(`(() => {
			const d = window.__RBX_STUDIO_RUNTIME__;
			const dbg = window.__vibeWin32Debug || {};
			window.__perfProbe = {
				t0: performance.now(),
				fb0: d.framebufferUpdates || 0,
				insns0: dbg.totalInsns || 0,
				rafDeltas: [],
				running: true,
			};
			let last = performance.now();
			function loop(now) {
				if (!window.__perfProbe?.running) return;
				window.__perfProbe.rafDeltas.push(now - last);
				last = now;
				requestAnimationFrame(loop);
			}
			requestAnimationFrame(loop);
		})()`);

		const tSweep0 = performance.now();
		for (let i = 0; i < 20; i++) {
			await page.send('Input.dispatchMouseEvent', {
				type: 'mouseMoved',
				x: 160 + i * 24,
				y: 220 + i * 6,
			});
			await pause(10);
		}
		await pause(400);
		const sweepWallMs = performance.now() - tSweep0;

		return await evalJson(`(() => {
			const p = window.__perfProbe;
			p.running = false;
			const d = window.__RBX_STUDIO_RUNTIME__;
			const dbg = window.__vibeWin32Debug || {};
			const sorted = [...p.rafDeltas].sort((a, b) => a - b);
			const avg = p.rafDeltas.reduce((a, b) => a + b, 0) / Math.max(1, p.rafDeltas.length);
			return {
				sweepWallMs: Number((${sweepWallMs}).toFixed(1)),
				rafCount: p.rafDeltas.length,
				avgRafMs: Number(avg.toFixed(2)),
				p95RafMs: Number((sorted[Math.floor(sorted.length * 0.95)] || 0).toFixed(2)),
				maxRafMs: Number((sorted[sorted.length - 1] || 0).toFixed(2)),
				fbUpdates: (d.framebufferUpdates || 0) - p.fb0,
				guestInsns: (dbg.totalInsns || 0) - p.insns0,
			};
		})()`);
	};
	const mouseSweep = await measureMouseSweep();

	// Single click latency
	const clickBefore = await evalJson(`({
		fb: window.__RBX_STUDIO_RUNTIME__.framebufferUpdates || 0,
		insns: window.__vibeWin32Debug?.totalInsns || 0,
	})`);
	const tClick0 = performance.now();
	await page.send('Input.dispatchMouseEvent', {
		type: 'mousePressed',
		x: 640,
		y: 380,
		button: 'left',
		clickCount: 1,
	});
	await page.send('Input.dispatchMouseEvent', {
		type: 'mouseReleased',
		x: 640,
		y: 380,
		button: 'left',
		clickCount: 1,
	});
	let clickInsnAdvanceMs = null;
	let clickPixelMs = null;
	while (performance.now() - tClick0 < 2000) {
		const cur = await evalJson(`({
			fb: window.__RBX_STUDIO_RUNTIME__.framebufferUpdates || 0,
			insns: window.__vibeWin32Debug?.totalInsns || 0,
			waiting: Boolean(window.__vibeWin32Debug?.waitingForMessage),
		})`);
		if (clickInsnAdvanceMs === null && cur.insns > clickBefore.insns) {
			clickInsnAdvanceMs = performance.now() - tClick0;
		}
		if (clickPixelMs === null && cur.fb > clickBefore.fb) {
			clickPixelMs = performance.now() - tClick0;
		}
		if (clickInsnAdvanceMs !== null && cur.waiting && performance.now() - tClick0 > 200) break;
		await pause(25);
	}
	const clickAfter = await evalJson(`({
		fb: window.__RBX_STUDIO_RUNTIME__.framebufferUpdates || 0,
		insns: window.__vibeWin32Debug?.totalInsns || 0,
	})`);
	const clickMetrics = {
		insnAdvanceMs: clickInsnAdvanceMs !== null ? Number(clickInsnAdvanceMs.toFixed(1)) : null,
		pixelMs: clickPixelMs !== null ? Number(clickPixelMs.toFixed(1)) : null,
		fbUpdates: clickAfter.fb - clickBefore.fb,
		guestInsns: clickAfter.insns - clickBefore.insns,
	};

	// ---- PHASE 4: Viewport resize end-to-end (1280x760 -> 1440x900) ----
	const measureResize = async (w, h) => {
		const before = await evalJson(`({
			fb: window.__RBX_STUDIO_RUNTIME__.framebufferUpdates || 0,
			insns: window.__vibeWin32Debug?.totalInsns || 0,
			frames: window.__vibeWin32Debug?.frame || 0,
		})`);
		const t0 = performance.now();
		await page.send('Emulation.setDeviceMetricsOverride', {
			width: w,
			height: h,
			deviceScaleFactor: 1,
			mobile: false,
		});
		let resizeAppliedMs = null;
		let firstFbMs = null;
		let settledMs = null;
		let idleStreak = 0;
		while (performance.now() - t0 < 10_000) {
			const st = await evalJson(`({
				fb: window.__RBX_STUDIO_RUNTIME__.framebufferUpdates || 0,
				lastResize: window.__RBX_STUDIO_RUNTIME__.lastResize,
				insns: window.__vibeWin32Debug?.totalInsns || 0,
				frames: window.__vibeWin32Debug?.frame || 0,
				waiting: Boolean(window.__vibeWin32Debug?.waitingForMessage),
			})`);
			if (
				resizeAppliedMs === null &&
				st.lastResize &&
				st.lastResize.requestedWidth === w &&
				st.lastResize.requestedHeight === h
			) {
				resizeAppliedMs = performance.now() - t0;
			}
			if (firstFbMs === null && st.fb > before.fb) {
				firstFbMs = performance.now() - t0;
			}
			if (resizeAppliedMs !== null && st.waiting) {
				idleStreak++;
				if (idleStreak >= 3) {
					settledMs = performance.now() - t0;
					break;
				}
			} else {
				idleStreak = 0;
			}
			await pause(30);
		}
		const after = await evalJson(`(() => {
			const d = window.__RBX_STUDIO_RUNTIME__;
			const dbg = window.__vibeWin32Debug || {};
			const canvases = [...document.querySelectorAll('canvas')].map((c) => {
				const r = c.getBoundingClientRect();
				return { cls: c.className, w: c.width, h: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height) };
			});
			return {
				fb: d.framebufferUpdates || 0,
				insns: dbg.totalInsns || 0,
				frames: dbg.frame || 0,
				lastResize: d.lastResize,
				canvases,
			};
		})()`);
		return {
			target: `${w}x${h}`,
			resizeAppliedMs: resizeAppliedMs !== null ? Number(resizeAppliedMs.toFixed(1)) : null,
			firstFbMs: firstFbMs !== null ? Number(firstFbMs.toFixed(1)) : null,
			settledMs: settledMs !== null ? Number(settledMs.toFixed(1)) : Number((performance.now() - t0).toFixed(1)),
			fbUpdates: after.fb - before.fb,
			guestFrames: after.frames - before.frames,
			guestInsns: after.insns - before.insns,
			lastResize: after.lastResize,
			canvases: after.canvases,
		};
	};

	const resize1440 = await measureResize(1440, 900);
	const resize1280 = await measureResize(1280, 760);

	const report = {
		source: 'live-cdp',
		url: targetUrl,
		loadavg: os.loadavg().map((v) => Number(v.toFixed(2))),
		nodePeakRssMB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
		boot: {
			navToRunningMs: Number(navToRunningMs.toFixed(1)),
			firstFbAfterRunningMs: firstFbAt !== null ? Number(firstFbAt.toFixed(1)) : null,
			postRunningSettleMs: Number(postRunningSettleMs.toFixed(1)),
			...bootSnapshot,
		},
		idle: idleMetrics,
		mouseSweep,
		click: clickMetrics,
		resize1440,
		resize1280,
		pageErrors: page.errors,
	};

	if (jsonOut) {
		fs.mkdirSync(path.dirname(jsonOut), { recursive: true });
		fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2));
	}
	console.log(JSON.stringify(report, null, 2));
} finally {
	if (page) await page.close().catch(() => {});
	await browser.close().catch(() => {});
}
