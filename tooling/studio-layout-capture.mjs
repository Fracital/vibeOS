#!/usr/bin/env node
// Drives the real Roblox Studio PE32 app running inside vibeOS in local headless
// Chrome, probes every Win32 window and UI surface, tests the real Open / place
// load flow, and measures browser responsiveness (rAF deltas and canvas blits).
//
// Usage: VIBEOS_CHROME=/opt/google/chrome/chrome node tooling/studio-layout-capture.mjs [--out=DIR]

import { createServer } from 'node:http';
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve, normalize } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.svg': 'image/svg+xml',
	'.br': 'application/octet-stream',
	'.gz': 'application/octet-stream',
	'.vds': 'application/octet-stream',
	'.vab': 'application/octet-stream',
	'.xml': 'application/xml; charset=utf-8',
	'.pem': 'application/x-pem-file',
	'.dll': 'application/octet-stream',
	'.exe': 'application/octet-stream',
	'.rbxl': 'application/octet-stream',
	'.rbxlx': 'application/xml; charset=utf-8',
	'.rbxmx': 'application/xml; charset=utf-8',
};

function argValue(name, fallback) {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
}

const ROOT = resolve(argValue('root', new URL('..', import.meta.url).pathname));
const DIST = join(ROOT, 'dist');
const OUT_DIR = resolve(argValue('out', join(ROOT, '.studio-verify')));
const PLACE_DISK_PATH = '/home/dev/.cache/vibeos-roblox-studio/stage/Places/Crossroads.rbxl';

async function serveDist() {
	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url, 'http://127.0.0.1');
			let rel = decodeURIComponent(url.pathname);
			if (rel.endsWith('/')) rel += 'index.html';
			let path = normalize(join(DIST, rel));
			if (!path.startsWith(DIST)) {
				res.writeHead(403).end('forbidden');
				return;
			}
			if (!existsSync(path)) {
				// When tooling/version-native.mjs dist is skipped, /native/v/<hash>/*
				// only has manifest.json and rootfs-light.data.gz; fall back to /native/session/*.
				const m = rel.match(/^\/native\/v\/[^/]+\/(.+)$/);
				if (m) {
					const fallback = normalize(join(DIST, 'native', 'session', m[1]));
					if (fallback.startsWith(DIST) && existsSync(fallback)) {
						path = fallback;
					}
				}
			}
			if (!existsSync(path)) {
				res.writeHead(404).end('not found');
				return;
			}
			const info = await stat(path);
			const body = await readFile(path);
			res.writeHead(200, {
				'content-type': MIME[extname(path)] || 'application/octet-stream',
				'content-length': info.size,
				'cache-control': 'no-store',
				'cross-origin-opener-policy': 'same-origin',
				'cross-origin-embedder-policy': 'require-corp',
				'cross-origin-resource-policy': 'cross-origin',
			});
			res.end(body);
		} catch (err) {
			res.writeHead(500).end(String(err));
		}
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	const port = server.address().port;
	return { server, port };
}

// Installs a lightweight rAF + canvas putImageData/drawImage profiler on the page.
const INSTALL_PROFILER = `(() => {
	if (globalThis.__studioPerf) return true;
	const state = {
		rafDeltas: [],
		blitTimes: [],
		blitByHwnd: {},
		longFrames: [],
		lastRaf: performance.now(),
		running: true,
		phase: 'init',
		phaseStats: {},
	};
	const ensurePhase = (name) => {
		if (!state.phaseStats[name]) {
			state.phaseStats[name] = {
				startMs: performance.now(),
				endMs: 0,
				rafDeltas: [],
				blitIntervals: [],
				lastBlitAt: 0,
				blitCount: 0,
				maxRafMs: 0,
			};
		}
		return state.phaseStats[name];
	};
	ensurePhase('init');

	const origPutImageData = CanvasRenderingContext2D.prototype.putImageData;
	CanvasRenderingContext2D.prototype.putImageData = function (...args) {
		const c = this.canvas;
		if (c && c.classList && (c.classList.contains('w32-gdi-canvas') || c.classList.contains('w32-child-canvas'))) {
			const now = performance.now();
			const ps = ensurePhase(state.phase);
			if (ps.lastBlitAt > 0) ps.blitIntervals.push(now - ps.lastBlitAt);
			ps.lastBlitAt = now;
			ps.blitCount++;
			const wnd = c.closest('.w32-window');
			const hwnd = c.closest('[data-hwnd]')?.dataset?.hwnd || wnd?.dataset?.hwnd || 'unknown';
			state.blitByHwnd[hwnd] = (state.blitByHwnd[hwnd] || 0) + 1;
		}
		return origPutImageData.apply(this, args);
	};

	const tick = (now) => {
		if (!state.running) return;
		const dt = now - state.lastRaf;
		state.lastRaf = now;
		const ps = ensurePhase(state.phase);
		if (dt > 0 && dt < 60000) {
			ps.rafDeltas.push(dt);
			if (dt > ps.maxRafMs) ps.maxRafMs = dt;
			if (dt >= 50) state.longFrames.push({ phase: state.phase, at: Math.round(now), dt: Math.round(dt) });
		}
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);

	globalThis.__studioPerf = {
		setPhase(name) {
			const prev = state.phaseStats[state.phase];
			if (prev) prev.endMs = performance.now();
			state.phase = name;
			ensurePhase(name);
		},
		summary() {
			const summarize = (arr) => {
				if (!arr.length) return { count: 0, min: 0, p50: 0, p95: 0, max: 0, avg: 0 };
				const sorted = [...arr].sort((a, b) => a - b);
				const sum = sorted.reduce((a, b) => a + b, 0);
				const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
				return {
					count: sorted.length,
					min: Number(sorted[0].toFixed(2)),
					p50: Number(pick(0.5).toFixed(2)),
					p95: Number(pick(0.95).toFixed(2)),
					max: Number(sorted[sorted.length - 1].toFixed(2)),
					avg: Number((sum / sorted.length).toFixed(2)),
				};
			};
			const phases = {};
			for (const [name, ps] of Object.entries(state.phaseStats)) {
				const durMs = Math.max(1, (ps.endMs || performance.now()) - ps.startMs);
				phases[name] = {
					durationMs: Math.round(durMs),
					raf: summarize(ps.rafDeltas),
					blitCount: ps.blitCount,
					blitFps: Number(((ps.blitCount * 1000) / durMs).toFixed(2)),
					blitIntervalMs: summarize(ps.blitIntervals),
				};
			}
			return {
				phases,
				blitByHwnd: state.blitByHwnd,
				longFrameCount: state.longFrames.length,
				worstLongFrames: state.longFrames.slice().sort((a, b) => b.dt - a.dt).slice(0, 12),
			};
		},
	};
	return true;
})()`;

// Detailed probe of all Win32 windows, canvases, child DOM widgets, portals/dialogs, and host windows.
const WINDOW_PROBE = `(() => {
	const windows = [];
	for (const el of document.querySelectorAll('.w32-window')) {
		const r = el.getBoundingClientRect();
		const client = el.querySelector('.w32-client');
		const menubar = el.querySelector('.w32-menubar');
		const canvases = [...el.querySelectorAll('canvas')].map((c) => {
			const cr = c.getBoundingClientRect();
			return {
				cls: c.className,
				attrW: c.width,
				attrH: c.height,
				cssW: Math.round(cr.width),
				cssH: Math.round(cr.height),
				x: Math.round(cr.left),
				y: Math.round(cr.top),
			};
		});
		const children = [...el.querySelectorAll('[data-hwnd], [data-w32-class]')].map((ch) => {
			const chr = ch.getBoundingClientRect();
			return {
				hwnd: ch.dataset.hwnd || null,
				w32Class: ch.dataset.w32Class || null,
				cls: ch.className,
				text: (ch.textContent || '').trim().slice(0, 80),
				rect: { x: Math.round(chr.left), y: Math.round(chr.top), w: Math.round(chr.width), h: Math.round(chr.height) },
			};
		});
		const webviews = [...el.querySelectorAll('iframe')].map((fr) => {
			const frr = fr.getBoundingClientRect();
			return {
				src: fr.src || '',
				rect: { x: Math.round(frr.left), y: Math.round(frr.top), w: Math.round(frr.width), h: Math.round(frr.height) },
			};
		});
		windows.push({
			hwnd: el.dataset.hwnd || null,
			w32Class: el.dataset.w32Class || null,
			cls: el.className,
			title: el.querySelector('.w32-title')?.textContent?.trim() || '',
			rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
			client: client
				? (() => {
						const cr = client.getBoundingClientRect();
						return { x: Math.round(cr.left), y: Math.round(cr.top), w: Math.round(cr.width), h: Math.round(cr.height) };
					})()
				: null,
			menubar: menubar ? (menubar.textContent || '').trim().slice(0, 120) : null,
			canvases,
			childCount: children.length,
			children: children.slice(0, 20),
			webviews,
		});
	}
	const hosts = [];
	for (const el of document.querySelectorAll('.vo-window')) {
		if (el.hidden) continue;
		const r = el.getBoundingClientRect();
		const content = el.querySelector('.vo-window-content') || el;
		const cr = content.getBoundingClientRect();
		hosts.push({
			id: el.dataset.windowId || null,
			title: el.querySelector('.vo-window-title')?.textContent?.trim() || '',
			cls: el.className,
			rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
			content: { x: Math.round(cr.left), y: Math.round(cr.top), w: Math.round(cr.width), h: Math.round(cr.height) },
		});
	}
	const dialogs = [...document.querySelectorAll('.w32-msgbox-backdrop, .vgtk-file-chooser, [role="dialog"], .vo-dialog')].map((d) => {
		const r = d.getBoundingClientRect();
		return {
			cls: d.className,
			text: (d.textContent || '').trim().slice(0, 200),
			rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
		};
	});
	return { windows, hosts, dialogs };
})()`;

// Samples a canvas's pixel signature (checksum + non-white/non-black region stats)
// so we can detect whether an action actually repainted the guest canvas.
const CANVAS_SIG = `(() => {
	const out = {};
	for (const el of document.querySelectorAll('.w32-window')) {
		const hwnd = el.dataset.hwnd || el.className;
		const canvases = [...el.querySelectorAll('canvas.w32-gdi-canvas, canvas.w32-child-canvas')];
		const entries = [];
		for (let idx = 0; idx < canvases.length; idx++) {
			const c = canvases[idx];
			const r = c.getBoundingClientRect();
			if (c.width === 0 || c.height === 0 || r.width === 0 || r.height === 0) continue;
			const ctx = c.getContext('2d');
			if (!ctx) continue;
			const data = ctx.getImageData(0, 0, c.width, c.height).data;
			let hash = 2166136261;
			let nonWhite = 0;
			for (let i = 0; i < data.length; i += 64) {
				const rv = data[i], gv = data[i + 1], bv = data[i + 2], av = data[i + 3];
				if (av === 0) continue;
				hash ^= (rv << 16) | (gv << 8) | bv;
				hash = Math.imul(hash, 16777619) >>> 0;
				if (rv < 250 || gv < 250 || bv < 250) nonWhite++;
			}
			if (nonWhite > 0 || c.classList.contains('w32-gdi-canvas')) {
				entries.push({ idx, cls: c.className, w: c.width, h: c.height, hash: hash.toString(16), nonWhite });
			}
		}
		out[hwnd] = entries;
	}
	return out;
})()`;

async function sendKey(page, key, code, keyCode, modifiers = 0) {
	await page.send('Input.dispatchKeyEvent', {
		type: 'keyDown',
		key,
		code,
		windowsVirtualKeyCode: keyCode,
		nativeVirtualKeyCode: keyCode,
		modifiers,
	});
	await pause(60);
	await page.send('Input.dispatchKeyEvent', {
		type: 'keyUp',
		key,
		code,
		windowsVirtualKeyCode: keyCode,
		nativeVirtualKeyCode: keyCode,
		modifiers,
	});
}

async function main() {
	await mkdir(OUT_DIR, { recursive: true });
	const { server, port } = await serveDist();
	const base = `http://127.0.0.1:${port}`;
	console.log(`serving dist/ at ${base}`);
	console.log(`place file on disk: ${PLACE_DISK_PATH} (exists=${existsSync(PLACE_DISK_PATH)})`);

	const report = {
		startedAt: new Date().toISOString(),
		placeDiskPath: PLACE_DISK_PATH,
		placeDiskExists: existsSync(PLACE_DISK_PATH),
		surfaces: [],
		placeLoad: null,
		responsiveness: null,
		pageErrors: [],
		consoleHighlights: [],
	};

	const browser = await launchBrowser(9335, 'studio-layout');
	const page = await openPage(browser.endpoint, { width: 1400, height: 900 });
	let consoleCursor = 0;
	const drainConsole = () => {
		const slice = page.console.slice(consoleCursor);
		consoleCursor = page.console.length;
		return slice;
	};

	try {
		await page.goto(`${base}/`);
		await pause(4000);
		await page.eval(INSTALL_PROFILER);
		await page.screenshot(`${OUT_DIR}/layout-desktop.png`);

		// Phase 1: Boot Studio and measure boot/snapshot resume stalls
		await page.eval(`globalThis.__studioPerf.setPhase('boot_resume')`);
		const tLaunch0 = Date.now();
		const opened = await page.eval(`(() => {
			const apps = globalThis.vibeosApps;
			if (!apps) return { ok: false, why: 'no vibeosApps' };
			apps.open('roblox-studio');
			return { ok: true };
		})()`);
		console.log('launch:', JSON.stringify(opened));

		let probe = await page.eval(WINDOW_PROBE);
		for (let i = 0; i < 60 && probe.windows.length === 0; i++) {
			await pause(2000);
			probe = await page.eval(WINDOW_PROBE);
			if (i % 3 === 0) console.log(`  boot poll ${i + 1}: windows=${probe.windows.length} hosts=${probe.hosts.length}`);
		}
		const bootWallMs = Date.now() - tLaunch0;
		await pause(4000);
		probe = await page.eval(WINDOW_PROBE);
		let sig = await page.eval(CANVAS_SIG);
		await page.screenshot(`${OUT_DIR}/layout-initial.png`);
		report.surfaces.push({
			surface: 'initial',
			screenshot: `${OUT_DIR}/layout-initial.png`,
			bootWallMs,
			windows: probe.windows,
			hosts: probe.hosts,
			dialogs: probe.dialogs,
			canvasSig: sig,
			console: drainConsole(),
		});
		console.log('initial windows:', JSON.stringify(probe.windows.map((w) => ({ hwnd: w.hwnd, cls: w.cls, title: w.title, rect: w.rect }))));

		// Phase 2: Measure live idle responsiveness for 5 seconds
		await page.eval(`globalThis.__studioPerf.setPhase('live_idle')`);
		await pause(5000);

		// Phase 3: Active interaction on Studio surfaces
		await page.eval(`globalThis.__studioPerf.setPhase('ui_interaction')`);

		// 3a. Inspect the popup canvas to find both buttons ("Login via Browser" and "Login via Studio")
		// In 01-initial.png, popup canvas is ~381x181; blue button is around (183, 121),
		// "Login via Studio" button is immediately to the right around (300, 121).
		const loginViaStudioTarget = await page.eval(`(() => {
			const popup = [...document.querySelectorAll('.w32-window')].find((el) => el.classList.contains('w32-external-secondary'));
			if (!popup) return { ok: false, why: 'no popup' };
			const canvas = popup.querySelector('canvas.w32-gdi-canvas');
			if (!canvas) return { ok: false, why: 'no canvas' };
			const r = canvas.getBoundingClientRect();
			return {
				ok: true,
				browserBtn: { x: Math.round(r.left + r.width * 0.36), y: Math.round(r.top + r.height * 0.67) },
				studioBtn: { x: Math.round(r.left + r.width * 0.72), y: Math.round(r.top + r.height * 0.67) },
				canvasRect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
			};
		})()`);
		console.log('popup targets:', JSON.stringify(loginViaStudioTarget));

		// Click "Login via Studio" first to see if it reveals an embedded login form or Studio workspace
		if (loginViaStudioTarget.ok) {
			await page.click(loginViaStudioTarget.studioBtn.x, loginViaStudioTarget.studioBtn.y);
			await pause(6000);
			const pAfter = await page.eval(WINDOW_PROBE);
			const sAfter = await page.eval(CANVAS_SIG);
			await page.screenshot(`${OUT_DIR}/layout-login-via-studio.png`);
			report.surfaces.push({
				surface: 'login-via-studio',
				action: `click (${loginViaStudioTarget.studioBtn.x}, ${loginViaStudioTarget.studioBtn.y})`,
				screenshot: `${OUT_DIR}/layout-login-via-studio.png`,
				windows: pAfter.windows,
				hosts: pAfter.hosts,
				dialogs: pAfter.dialogs,
				canvasSig: sAfter,
				console: drainConsole(),
			});
			console.log('after Login via Studio:', JSON.stringify(pAfter.windows.map((w) => ({ hwnd: w.hwnd, title: w.title, rect: w.rect }))));
		}

		// Try closing the secondary popup (Escape, then click host close button if still open)
		await sendKey(page, 'Escape', 'Escape', 27, 0);
		await pause(2000);
		let pEsc = await page.eval(WINDOW_PROBE);
		if (pEsc.windows.some((w) => w.cls.includes('w32-external-secondary'))) {
			// Try clicking the close button on the secondary host window
			const closeBtn = await page.eval(`(() => {
				const sec = document.querySelector('.w32-external-secondary');
				const host = sec?.closest('.vo-window');
				const btn = host?.querySelector('.vo-win-close, button[aria-label*="Close"], .vo-window-close');
				if (!btn) return { ok: false, hostHtml: host?.querySelector('.vo-window-header, .vo-titlebar')?.innerHTML?.slice(0, 300) || '' };
				const r = btn.getBoundingClientRect();
				return { ok: true, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
			})()`);
			console.log('popup close button:', JSON.stringify(closeBtn));
			if (closeBtn.ok) {
				await page.click(closeBtn.x, closeBtn.y);
				await pause(3000);
			}
		}
		pEsc = await page.eval(WINDOW_PROBE);
		const sEsc = await page.eval(CANVAS_SIG);
		await page.screenshot(`${OUT_DIR}/layout-after-popup-dismiss.png`);
		report.surfaces.push({
			surface: 'after-popup-dismiss',
			action: 'Escape + close secondary popup if still present',
			screenshot: `${OUT_DIR}/layout-after-popup-dismiss.png`,
			windows: pEsc.windows,
			hosts: pEsc.hosts,
			dialogs: pEsc.dialogs,
			canvasSig: sEsc,
			console: drainConsole(),
		});
		console.log('after popup dismiss:', JSON.stringify(pEsc.windows.map((w) => ({ hwnd: w.hwnd, title: w.title, rect: w.rect }))));

		// Focus the primary Studio canvas
		const primaryCanvas = await page.eval(`(() => {
			const primary = document.querySelector('.w32-window.w32-embedded-primary') || document.querySelector('.w32-window');
			const c = primary?.querySelector('canvas.w32-gdi-canvas');
			if (!c) return null;
			const r = c.getBoundingClientRect();
			return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
		})()`);
		console.log('primary canvas:', JSON.stringify(primaryCanvas));

		// Drive ribbon / menu bar & Studio panels via real clicks and keyboard chords
		const surfaceActions = [
			{
				name: 'ribbon-menubar',
				run: async () => {
					if (primaryCanvas) {
						// Click top-left menu/ribbon region and press Alt
						await page.click(primaryCanvas.x + 28, primaryCanvas.y + 14);
						await pause(1000);
					}
					await sendKey(page, 'Alt', 'AltLeft', 18, 1);
					await pause(1500);
					await sendKey(page, 'f', 'KeyF', 70, 1); // Alt+F
					await pause(2000);
				},
			},
			{
				name: 'new-place-ctrl-n',
				run: async () => {
					if (primaryCanvas) {
						await page.click(primaryCanvas.x + Math.round(primaryCanvas.w / 2), primaryCanvas.y + Math.round(primaryCanvas.h / 2));
						await pause(500);
					}
					// Ctrl+N (modifiers=2 is Ctrl in CDP)
					await sendKey(page, 'n', 'KeyN', 78, 2);
					await pause(4000);
				},
			},
			{
				name: 'view-panels-chords',
				run: async () => {
					// Try Alt+V (View tab/menu) and standard Studio panel toggles if workspace is open
					await sendKey(page, 'v', 'KeyV', 86, 1);
					await pause(1500);
					// Drag across the main viewport area to test mouse drag responsiveness
					if (primaryCanvas) {
						const cx = primaryCanvas.x + Math.round(primaryCanvas.w * 0.5);
						const cy = primaryCanvas.y + Math.round(primaryCanvas.h * 0.5);
						await page.mouse('mouseMoved', cx, cy, 'none', 0);
						await page.mouse('mousePressed', cx, cy, 'right', 1);
						await page.mouse('mouseMoved', cx + 80, cy + 30, 'right', 0);
						await page.mouse('mouseReleased', cx + 80, cy + 30, 'right', 1);
						await pause(1500);
					}
				},
			},
		];

		for (const act of surfaceActions) {
			await act.run();
			const p = await page.eval(WINDOW_PROBE);
			const s = await page.eval(CANVAS_SIG);
			const shotPath = `${OUT_DIR}/layout-${act.name}.png`;
			await page.screenshot(shotPath);
			report.surfaces.push({
				surface: act.name,
				screenshot: shotPath,
				windows: p.windows,
				hosts: p.hosts,
				dialogs: p.dialogs,
				canvasSig: s,
				console: drainConsole(),
			});
			console.log(`surface ${act.name}: windows=${p.windows.length} dialogs=${p.dialogs.length} sig=${JSON.stringify(s)}`);
		}

		// Phase 4: Exercise the real Open Place dialog path (Ctrl+O)
		await page.eval(`globalThis.__studioPerf.setPhase('place_load')`);
		if (primaryCanvas) {
			await page.click(primaryCanvas.x + Math.round(primaryCanvas.w / 2), primaryCanvas.y + Math.round(primaryCanvas.h / 2));
			await pause(400);
		}
		await sendKey(page, 'o', 'KeyO', 79, 2); // Ctrl+O
		await pause(4000);
		let pOpen = await page.eval(WINDOW_PROBE);
		let sOpen = await page.eval(CANVAS_SIG);
		let openConsole = drainConsole();

		// Also check if Crossroads.rbxl is present in the vibeOS kernel VFS and test launching
		// a second invocation or passing Crossroads.rbxl as arg if Studio is still on login screen.
		const vfsCheck = await page.eval(`(async () => {
			try {
				const k = globalThis.__vibeKernel || null;
				return { hasGlobalKernel: !!k };
			} catch (e) {
				return { error: String(e) };
			}
		})()`);

		await page.screenshot(`${OUT_DIR}/place-load.png`);

		// Also test launching Studio with the staged Crossroads.rbxl path as a command-line arg
		// after closing the first Studio host window.
		await page.eval(`(() => {
			for (const w of document.querySelectorAll('.vo-window')) {
				if (/Roblox/i.test(w.querySelector('.vo-window-title')?.textContent || '')) {
					const btn = w.querySelector('.vo-win-close, button[aria-label*="Close"], .vo-window-close');
					if (btn) btn.click();
				}
			}
		})()`);
		await pause(2000);
		await page.eval(`(() => {
			globalThis.vibeosApps?.open('roblox-studio', ['C:\\\\RobloxStudio\\\\Places\\\\Crossroads.rbxl']);
		})()`);
		let pArg = await page.eval(WINDOW_PROBE);
		for (let i = 0; i < 15 && pArg.windows.length === 0; i++) {
			await pause(1500);
			pArg = await page.eval(WINDOW_PROBE);
		}
		await pause(2000);
		pArg = await page.eval(WINDOW_PROBE);
		const sArg = await page.eval(CANVAS_SIG);
		const argConsole = drainConsole();
		await page.screenshot(`${OUT_DIR}/place-load-arg.png`);

		report.placeLoad = {
			method: 'Ctrl+O on active Roblox Studio window + relaunch with C:\\RobloxStudio\\Places\\Crossroads.rbxl arg',
			placeDiskPath: PLACE_DISK_PATH,
			screenshot: `${OUT_DIR}/place-load.png`,
			argLaunchScreenshot: `${OUT_DIR}/place-load-arg.png`,
			windows: pOpen.windows,
			hosts: pOpen.hosts,
			dialogs: pOpen.dialogs,
			canvasSig: sOpen,
			vfsCheck,
			console: openConsole,
			argLaunchWindows: pArg.windows.map((w) => ({ hwnd: w.hwnd, w32Class: w.w32Class, cls: w.cls, rect: w.rect })),
			argLaunchCanvasSig: sArg,
			argLaunchConsole: argConsole,
		};
		console.log('place-load Ctrl+O:', JSON.stringify({ windows: pOpen.windows.length, dialogs: pOpen.dialogs.length, consoleCount: openConsole.length }));

		// Phase 5: Post-interaction settle & collect responsiveness report
		await page.eval(`globalThis.__studioPerf.setPhase('post_settle')`);
		await pause(3000);
		report.responsiveness = await page.eval(`globalThis.__studioPerf.summary()`);
		report.pageErrors = page.errors.slice();
		report.consoleHighlights = page.console.filter((l) => /win32|studio|roblox|oauth|error|warn|exception|snapshot|asset|download|filedialog|portal/i.test(l));

		await writeFile(`${OUT_DIR}/layout-capture-report.json`, JSON.stringify(report, null, 2));
		console.log('responsiveness:', JSON.stringify(report.responsiveness, null, 2));
		console.log('pageErrors:', report.pageErrors.length);
		console.log('report written to', `${OUT_DIR}/layout-capture-report.json`);
	} finally {
		await page.close().catch(() => {});
		await browser.close();
		server.close();
	}
}

main().catch((err) => {
	console.error('FAILED', err);
	process.exit(1);
});
