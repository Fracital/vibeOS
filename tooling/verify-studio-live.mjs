#!/usr/bin/env node
// Live verification harness for https://roblox.in.net/{studio,studiowin,studiomac}.
// Collects asset headers/ETags, guest telemetry (instructions, fbUpdates, 0x10024/0x10074
// non-white pixel counts, guest console logs, Fetch failures, Wisp WebSocket creation,
// GuestMemoryError/crash/CSP counts), captures final PNGs, and optionally exercises the
// live FILE -> Open from File... -> baseplate.rbxlx place-open + IDE panel flow.
//
// Usage:
//   /home/dev/.local/opt/node/bin/node tooling/verify-studio-live.mjs \
//     --routes=/studio,/studiowin,/studiomac \
//     --warmup=200 \
//     --place-open=/studio \
//     --out=.studio-verify/live-final

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openPage, pause } from './cdp-browser.mjs';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);

function argValue(name, fallback) {
	const prefix = `--${name}=`;
	const hit = process.argv.find((a) => a.startsWith(prefix));
	return hit ? hit.slice(prefix.length) : fallback;
}

const BASE_ORIGIN = argValue('origin', 'https://roblox.in.net').replace(/\/+$/, '');
const ROUTES = argValue('routes', '/studio,/studiowin,/studiomac')
	.split(',')
	.map((s) => s.trim())
	.filter(Boolean);
const WARMUP_SEC = Number(argValue('warmup', '200'));
const MAC_WARMUP_SEC = Number(argValue('mac-warmup', '60'));
const PLACE_OPEN_ROUTE = argValue('place-open', '/studio');
const OUT_DIR = path.resolve(ROOT, argValue('out', '.studio-verify/live-final'));
const CDP_PORT = Number(argValue('port', '9348'));

fs.mkdirSync(OUT_DIR, { recursive: true });

function resolveChrome() {
	for (const c of [
		process.env.VIBEOS_CHROME || '',
		'/opt/google/chrome/chrome',
		path.join(os.homedir(), '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
		path.join(os.homedir(), '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome'),
	]) {
		if (c && fs.existsSync(c)) return c;
	}
	throw new Error('No Chrome/Chromium binary found');
}

async function launchChromeWithGpu(port, name) {
	const chromeBin = resolveChrome();
	const parent = process.env.VIBEOS_CHROME_PROFILE_DIR ?? path.join(os.homedir(), '.cache/vibebox/chrome-profiles');
	fs.mkdirSync(parent, { recursive: true });
	const profile = fs.mkdtempSync(path.join(parent, `verify-${name}-`));
	const child = spawn(
		chromeBin,
		[
			'--headless=new',
			`--remote-debugging-port=${port}`,
			`--user-data-dir=${profile}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--enable-unsafe-swiftshader',
			'--enable-unsafe-webgpu',
			'--use-angle=swiftshader',
			'--window-size=1440,900',
			'about:blank',
		],
		{ stdio: 'ignore' },
	);
	const endpoint = `http://127.0.0.1:${port}`;
	let version = null;
	for (let attempt = 0; attempt < 120 && !version; attempt++) {
		await pause(100);
		try {
			version = await (await fetch(`${endpoint}/json/version`)).json();
		} catch {
			// not ready
		}
	}
	if (!version) {
		child.kill('SIGKILL');
		fs.rmSync(profile, { recursive: true, force: true });
		throw new Error(`Chrome did not open CDP port ${port}`);
	}
	return {
		chromeBin,
		endpoint,
		version: version.Browser,
		async close() {
			child.kill('SIGTERM');
			await new Promise((resolve) => {
				const timer = setTimeout(() => {
					child.kill('SIGKILL');
					resolve();
				}, 3000);
				child.once('exit', () => {
					clearTimeout(timer);
					resolve();
				});
			});
			fs.rmSync(profile, { recursive: true, force: true });
		},
	};
}

async function probeAsset(url, includeBodyText = false) {
	const res = await fetch(url, { cache: 'no-store' });
	const buf = Buffer.from(await res.arrayBuffer());
	const out = {
		url,
		status: res.status,
		etag: res.headers.get('etag'),
		contentEncoding: res.headers.get('content-encoding'),
		bytes: buf.byteLength,
		sha256: crypto.createHash('sha256').update(buf).digest('hex'),
		coop: res.headers.get('cross-origin-opener-policy'),
		coep: res.headers.get('cross-origin-embedder-policy'),
	};
	if (includeBodyText) out.text = buf.toString('utf8');
	return out;
}

const SAMPLE_STATE_EXPR = `(() => {
	const d = window.__RBX_STUDIO_RUNTIME__ || null;
	const mac = window.__XNU_STUDIO_DIAG__ || window.__MACOS_STUDIO__ || null;
	const tree = d && typeof d.getWindowTree === 'function' ? d.getWindowTree() : null;
	const flatWindows = [];
	const walk = (w, depth = 0) => {
		if (!w) return;
		flatWindows.push({
			hwnd: w.hwnd,
			hwndHex: '0x' + (w.hwnd >>> 0).toString(16),
			visible: Boolean(w.visible),
			className: w.className || '',
			text: w.text || '',
			rect: w.rect || null,
			depth,
		});
		if (Array.isArray(w.children)) {
			for (const c of w.children) walk(c, depth + 1);
		}
	};
	if (tree && Array.isArray(tree.windows)) {
		for (const w of tree.windows) walk(w, 0);
	}

	const canvases = [];
	for (const c of document.querySelectorAll('canvas')) {
		const r = c.getBoundingClientRect();
		const hostHwnd = c.dataset?.hwnd || c.closest('[data-hwnd]')?.dataset?.hwnd || null;
		const entry = {
			id: c.id || null,
			cls: c.className || '',
			hwnd: hostHwnd,
			w: c.width,
			h: c.height,
			cssW: Math.round(r.width),
			cssH: Math.round(r.height),
			left: Math.round(r.left),
			top: Math.round(r.top),
			nonWhiteAll: -1,
			nonWhite16: -1,
			nonBlackAll: -1,
			topbarNonWhiteAll: -1,
		};
		if (c.width > 0 && c.height > 0) {
			try {
				const ctx = c.getContext('2d');
				if (ctx) {
					const data = ctx.getImageData(0, 0, c.width, c.height).data;
					let nwAll = 0;
					let nbAll = 0;
					let nw16 = 0;
					let topNw = 0;
					const topBytes = Math.min(data.length, c.width * 48 * 4);
					for (let i = 0; i < data.length; i += 4) {
						const a = data[i + 3];
						if (a === 0) continue;
						const rv = data[i], gv = data[i + 1], bv = data[i + 2];
						const isNw = rv < 245 || gv < 245 || bv < 245;
						const isNb = rv > 12 || gv > 12 || bv > 12;
						if (isNw) {
							nwAll++;
							if (i < topBytes) topNw++;
							if ((i & 63) === 0) nw16++;
						}
						if (isNb) nbAll++;
					}
					entry.nonWhiteAll = nwAll;
					entry.nonWhite16 = nw16;
					entry.nonBlackAll = nbAll;
					entry.topbarNonWhiteAll = topNw;
				}
			} catch {
				// WebGL/WebGPU canvas cannot be read via 2d context
			}
		}
		canvases.push(entry);
	}

	const bodyText = (document.body?.innerText || '').trim();
	const loaderEl = document.getElementById('studio-loader') || document.getElementById('studio-hud');
	const loaderVisible = loaderEl ? !loaderEl.hidden && getComputedStyle(loaderEl).display !== 'none' : false;
	const statusEl = document.getElementById('studio-status');
	const statusText = statusEl ? (statusEl.textContent || '').trim() : '';

	// Identify 0x10024 main canvas and 0x10074 body canvas
	const mainCanvas = canvases.find((c) => c.hwnd === '65572' || c.hwnd === '0x10024' || c.cls.includes('w32-gdi-canvas')) || null;
	// 0x10074 is decimal 65652, or the largest child canvas (e.g. 1438x869 or 1022x680)
	const bodyCanvas =
		canvases.find((c) => c.hwnd === '65652' || c.hwnd === '0x10074') ||
		canvases
			.filter((c) => c.cls.includes('w32-child-canvas') && c.w >= 800 && c.h >= 500 && c.nonWhiteAll > 0)
			.sort((a, b) => b.nonWhiteAll - a.nonWhiteAll)[0] ||
		canvases.filter((c) => c.cls.includes('w32-child-canvas')).sort((a, b) => b.w * b.h - a.w * a.h)[0] ||
		null;

	const loginModalVisible = flatWindows.some((w) => w.hwnd === 0x10078 && w.visible);
	const mainWindowVisible = flatWindows.some((w) => w.hwnd === 0x10024 && w.visible);

	return {
		href: location.href,
		title: document.title,
		platform: document.getElementById('studio-stage')?.dataset?.studioPlatform || null,
		crossOriginIsolated: Boolean(window.crossOriginIsolated),
		loaderVisible,
		statusText,
		bodyTextSample: bodyText.slice(0, 600),
		domContainsLoggingIn: /logging\s+in/i.test(bodyText),
		runtime: d
			? {
					buildId: d.buildId,
					stage: d.stage,
					error: d.error,
					engine: d.engine,
					snapshotUrl: d.snapshotUrl,
					snapshotStage: d.snapshotStage,
					authMode: d.authMode,
					authenticatedUser: d.authenticatedUser,
					autoLoginTriggered: d.autoLoginTriggered,
					decodeMs: d.decodeMs,
					resumeMs: d.resumeMs,
					windowCount: d.windowCount,
					visibleWindowCount: d.visibleWindowCount,
					framebufferUpdates: d.framebufferUpdates,
					instructions: d.instructions,
					windowTitles: d.windowTitles,
					guestLogCount: Array.isArray(d.guestLogs) ? d.guestLogs.length : 0,
			  }
			: null,
		macDiag: mac,
		loginModalVisible,
		mainWindowVisible,
		visibleWindows: flatWindows.filter((w) => w.visible),
		canvases,
		mainCanvas,
		bodyCanvas,
	};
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
	await pause(50);
	await page.send('Input.dispatchKeyEvent', {
		type: 'keyUp',
		key,
		code,
		windowsVirtualKeyCode: keyCode,
		nativeVirtualKeyCode: keyCode,
		modifiers,
	});
}

async function typeTextCdp(page, text) {
	for (const ch of text) {
		await page.send('Input.dispatchKeyEvent', {
			type: 'char',
			text: ch,
			unmodifiedText: ch,
		});
		await pause(30);
	}
}

async function clickCanvasPoint(page, selector, x, y) {
	const pt = await page.eval(`(() => {
		const el = document.querySelector(${JSON.stringify(selector)});
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: Math.round(r.left + ${x}), y: Math.round(r.top + ${y}), rect: { left: r.left, top: r.top, w: r.width, h: r.height } };
	})()`);
	if (!pt) return null;
	await page.mouse('mouseMoved', pt.x, pt.y, 'none', 0);
	await pause(40);
	await page.mouse('mousePressed', pt.x, pt.y, 'left', 1);
	await pause(80);
	await page.mouse('mouseReleased', pt.x, pt.y, 'left', 1);
	return pt;
}

async function clickHwndPoint(page, hwndDecimalOrHex, x, y) {
	const pt = await page.eval(`(() => {
		const target = ${JSON.stringify(String(hwndDecimalOrHex))};
		const el =
			document.querySelector('[data-hwnd="' + target + '"] canvas') ||
			document.querySelector('[data-hwnd="' + target + '"] .w32-client') ||
			document.querySelector('[data-hwnd="' + target + '"]');
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { x: Math.round(r.left + ${x}), y: Math.round(r.top + ${y}), rect: { left: r.left, top: r.top, w: r.width, h: r.height } };
	})()`);
	if (!pt) return null;
	await page.mouse('mouseMoved', pt.x, pt.y, 'none', 0);
	await pause(40);
	await page.mouse('mousePressed', pt.x, pt.y, 'left', 1);
	await pause(80);
	await page.mouse('mouseReleased', pt.x, pt.y, 'left', 1);
	return pt;
}

function scanLogs(consoleLines, guestLogs, pageErrors) {
	const all = [...consoleLines, ...guestLogs, ...pageErrors];
	const guestMemoryErrors = all.filter((l) => /GuestMemoryError/i.test(l));
	const crashLines = all.filter((l) =>
		/(eip=0x0\b|SIGSEGV|Access violation|UNHANDLED EXCEPTION|crash address|fatal error|abort\(\)|wasm trap|unreachable)/i.test(l),
	);
	const cspViolations = all.filter((l) => /Content Security Policy|Refused to (load|connect|execute|eval)/i.test(l));
	return {
		guestMemoryErrorCount: guestMemoryErrors.length,
		guestMemoryErrors: guestMemoryErrors.slice(0, 10),
		crashCount: crashLines.length,
		crashLines: crashLines.slice(0, 10),
		cspViolationCount: cspViolations.length,
		cspViolations: cspViolations.slice(0, 10),
	};
}

const WS_HOOK_SCRIPT = `(() => {
	if (window.__VERIFY_WS_EVENTS__) return;
	const t0 = performance.now();
	const events = [];
	window.__VERIFY_WS_EVENTS__ = events;
	const OrigWS = window.WebSocket;
	if (!OrigWS) return;
	window.WebSocket = function WrappedWebSocket(url, protocols) {
		const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
		const rec = {
			url: String(url),
			createdMs: Math.round(performance.now() - t0),
			openedMs: null,
			closedMs: null,
			closeCode: null,
			closeReason: null,
			wasClean: null,
			errorCount: 0,
		};
		events.push(rec);
		ws.addEventListener('open', () => {
			rec.openedMs = Math.round(performance.now() - t0);
		});
		ws.addEventListener('close', (ev) => {
			rec.closedMs = Math.round(performance.now() - t0);
			rec.closeCode = ev.code;
			rec.closeReason = ev.reason || '';
			rec.wasClean = Boolean(ev.wasClean);
		});
		ws.addEventListener('error', () => {
			rec.errorCount++;
		});
		return ws;
	};
	window.WebSocket.prototype = OrigWS.prototype;
	Object.assign(window.WebSocket, OrigWS);
})();`;

async function runPlaceOpenAndPanels(page, slug, routeReport) {
	const result = {
		attempted: true,
		alreadyInEditor: false,
		fileMenuOpened: false,
		openDialogAppeared: false,
		placeOpened: null,
		placeLoaded: false,
		panels: {},
		editCheck: null,
		screenshots: {},
	};

	const mainCanvasSel = 'canvas.w32-gdi-canvas';
	let st = await page.eval(SAMPLE_STATE_EXPR);

	const hasDockAlready = (st.visibleWindows || []).some((w) =>
		/(Explorer|Properties|Toolbox|Output|Command Bar)/i.test(w.text || ''),
	);
	const titleHasPlace = (st.visibleWindows || []).some(
		(w) => w.hwnd === 0x10024 && /(baseplate|crossroads|\.rbxl)/i.test(w.text || ''),
	);
	if (hasDockAlready || titleHasPlace) {
		result.alreadyInEditor = true;
		result.placeLoaded = true;
		result.placeOpened = 'pre-baked-editor';
		console.log(`[${slug}] Place/editor already open on resume (titleHasPlace=${titleHasPlace}, hasDockAlready=${hasDockAlready})`);
	}

	if (!result.placeLoaded) {
		let popupWin = null;
		for (let attempt = 0; attempt < 3 && !popupWin; attempt++) {
			console.log(`[${slug}] Clicking FILE at (22, 13) [attempt ${attempt + 1}]`);
			await clickCanvasPoint(page, mainCanvasSel, 22, 13);
			for (let i = 0; i < 30; i++) {
				await pause(500);
				st = await page.eval(SAMPLE_STATE_EXPR);
				popupWin = (st.visibleWindows || []).find((w) => /Popup/i.test(w.className));
				if (popupWin) break;
			}
		}
		if (popupWin) {
			result.fileMenuOpened = true;
			const fileMenuPng = path.join(OUT_DIR, `${slug}-place-01-file-menu.png`);
			await page.screenshot(fileMenuPng);
			result.screenshots.fileMenu = fileMenuPng;
			await pause(800);
			console.log(`[${slug}] Clicking Open from File... on popup ${popupWin.hwndHex} at (100, 68)`);
			const clicked =
				(await clickHwndPoint(page, popupWin.hwnd, 100, 68)) ||
				(await clickCanvasPoint(page, mainCanvasSel, (popupWin.rect?.left || 0) + 100, (popupWin.rect?.top || 0) + 68));
			console.log(`[${slug}] Open from File click:`, JSON.stringify(clicked));

			let openDlg = null;
			for (let i = 0; i < 90; i++) {
				await pause(500);
				st = await page.eval(SAMPLE_STATE_EXPR);
				openDlg = (st.visibleWindows || []).find((w) => /Open Roblox File/i.test(w.text || ''));
				if (openDlg) break;
			}
			if (openDlg) {
				result.openDialogAppeared = true;
				await pause(2500);
				const dlgPng = path.join(OUT_DIR, `${slug}-place-02-open-dialog.png`);
				await page.screenshot(dlgPng);
				result.screenshots.openDialog = dlgPng;

				const targetPlace = 'C:/RobloxStudio/Places/baseplate.rbxlx';
				console.log(`[${slug}] Typing ${targetPlace} into ${openDlg.hwndHex}`);
				await clickHwndPoint(page, openDlg.hwnd, 250, 358);
				await pause(300);
				await typeTextCdp(page, targetPlace);
				await pause(500);
				await clickHwndPoint(page, openDlg.hwnd, 590, 358);
				await pause(800);
				await sendKey(page, 'Enter', 'Enter', 13, 0);

				for (let i = 0; i < 45; i++) {
					await pause(1000);
					st = await page.eval(SAMPLE_STATE_EXPR);
					const stillOpen = (st.visibleWindows || []).some((w) => w.hwnd === openDlg.hwnd);
					const titleOk = (st.visibleWindows || []).some(
						(w) => w.hwnd === 0x10024 && /(baseplate|crossroads|\.rbxl)/i.test(w.text || ''),
					);
					const docksOk = (st.visibleWindows || []).some((w) => /(Explorer|Properties|Toolbox)/i.test(w.text || ''));
					if (!stillOpen && (titleOk || docksOk || i >= 20)) {
						result.placeLoaded = !stillOpen;
						result.placeOpened = 'Places/baseplate.rbxlx';
						break;
					}
				}
			}
		}
	}

	const placeOpenPng = path.join(OUT_DIR, `${slug}-place-03-opened.png`);
	await page.screenshot(placeOpenPng);
	result.screenshots.placeOpened = placeOpenPng;
	st = await page.eval(SAMPLE_STATE_EXPR);
	result.postOpenState = {
		mainCanvasNonWhiteAll: st.mainCanvas?.nonWhiteAll ?? -1,
		bodyCanvasNonWhiteAll: st.bodyCanvas?.nonWhiteAll ?? -1,
		fbUpdates: st.runtime?.framebufferUpdates ?? 0,
		visibleWindowCount: st.visibleWindows?.length ?? 0,
		visibleTitles: (st.visibleWindows || []).map((w) => `${w.hwndHex}:${w.text || w.className}`),
	};

	const panelSteps = [
		{ id: 'ribbon_view', label: 'Ribbon (VIEW tab)', x: 432, y: 13, waitMs: 3500 },
		{ id: 'explorer', label: 'Explorer', x: 35, y: 65, waitMs: 3500 },
		{ id: 'properties', label: 'Properties', x: 102, y: 65, waitMs: 3500 },
		{ id: 'toolbox', label: 'Toolbox / Asset Manager', x: 154, y: 42, waitMs: 3500 },
		{ id: 'command_bar', label: 'Command Bar', x: 178, y: 89, waitMs: 3500 },
	];

	for (const step of panelSteps) {
		const before = await page.eval(SAMPLE_STATE_EXPR);
		const fbBefore = before.runtime?.framebufferUpdates ?? 0;
		const mainNwBefore = before.mainCanvas?.nonWhiteAll ?? -1;
		console.log(`[${slug}] Panel check: ${step.label} at (${step.x}, ${step.y})`);
		await clickCanvasPoint(page, mainCanvasSel, step.x, step.y);
		await pause(step.waitMs);
		const pState = await page.eval(SAMPLE_STATE_EXPR);
		const png = path.join(OUT_DIR, `${slug}-panel-${step.id}.png`);
		await page.screenshot(png);
		result.screenshots[step.id] = png;
		result.panels[step.id] = {
			label: step.label,
			png,
			fbBefore,
			fbAfter: pState.runtime?.framebufferUpdates ?? 0,
			fbDelta: (pState.runtime?.framebufferUpdates ?? 0) - fbBefore,
			mainNwBefore,
			mainCanvasNonWhiteAll: pState.mainCanvas?.nonWhiteAll ?? -1,
			bodyCanvasNonWhiteAll: pState.bodyCanvas?.nonWhiteAll ?? -1,
			visibleWindowCount: pState.visibleWindows?.length ?? 0,
			visibleTitles: (pState.visibleWindows || []).map((w) => `${w.hwndHex}:${w.text || w.className}`),
			instructions: pState.runtime?.instructions ?? 0,
		};
	}

	// Script Editor: click into Explorer if present and double-click HelloScript
	const preScript = await page.eval(SAMPLE_STATE_EXPR);
	const fbPreScript = preScript.runtime?.framebufferUpdates ?? 0;
	const explorerWin = preScript.visibleWindows.find((w) => /Explorer/i.test(w.text || ''));
	const scriptEditorPng = path.join(OUT_DIR, `${slug}-panel-script_editor.png`);
	if (explorerWin && explorerWin.rect) {
		const ex = explorerWin.rect.left + 80;
		const ey = explorerWin.rect.top + 85;
		await clickCanvasPoint(page, mainCanvasSel, ex, ey);
		await pause(180);
		await clickCanvasPoint(page, mainCanvasSel, ex, ey);
		await pause(3500);
	}
	await page.screenshot(scriptEditorPng);
	const sState = await page.eval(SAMPLE_STATE_EXPR);
	result.screenshots.script_editor = scriptEditorPng;
	result.panels.script_editor = {
		label: 'Script Editor',
		png: scriptEditorPng,
		explorerFound: Boolean(explorerWin),
		fbBefore: fbPreScript,
		fbAfter: sState.runtime?.framebufferUpdates ?? 0,
		fbDelta: (sState.runtime?.framebufferUpdates ?? 0) - fbPreScript,
		mainCanvasNonWhiteAll: sState.mainCanvas?.nonWhiteAll ?? -1,
		bodyCanvasNonWhiteAll: sState.bodyCanvas?.nonWhiteAll ?? -1,
		visibleWindowCount: sState.visibleWindows?.length ?? 0,
		visibleTitles: (sState.visibleWindows || []).map((w) => `${w.hwndHex}:${w.text || w.className}`),
		instructions: sState.runtime?.instructions ?? 0,
	};

	// Row 7: Real edit check (switch to HOME tab, click Part / insert via Command Bar, verify fbDelta > 0)
	const preEdit = await page.eval(SAMPLE_STATE_EXPR);
	const fbPreEdit = preEdit.runtime?.framebufferUpdates ?? 0;
	const mainNwPreEdit = preEdit.mainCanvas?.nonWhiteAll ?? -1;
	const logsPreEdit = preEdit.runtime?.guestLogCount ?? 0;
	// Click HOME tab (around x=78, y=13) then Part button (around x=375, y=65)
	await clickCanvasPoint(page, mainCanvasSel, 78, 13);
	await pause(2000);
	await clickCanvasPoint(page, mainCanvasSel, 375, 65);
	await pause(3000);
	const postEdit = await page.eval(SAMPLE_STATE_EXPR);
	const editPng = path.join(OUT_DIR, `${slug}-place-04-real-edit.png`);
	await page.screenshot(editPng);
	result.screenshots.realEdit = editPng;
	result.editCheck = {
		png: editPng,
		fbBefore: fbPreEdit,
		fbAfter: postEdit.runtime?.framebufferUpdates ?? 0,
		fbDelta: (postEdit.runtime?.framebufferUpdates ?? 0) - fbPreEdit,
		mainNwBefore: mainNwPreEdit,
		mainNwAfter: postEdit.mainCanvas?.nonWhiteAll ?? -1,
		mainNwDelta: (postEdit.mainCanvas?.nonWhiteAll ?? -1) - mainNwPreEdit,
		newGuestLogs: (postEdit.runtime?.guestLogCount ?? 0) - logsPreEdit,
	};

	routeReport.placeOpen = result;
}

async function verifyRoute(browser, routePath) {
	const url = routePath.startsWith('http') ? routePath : `${BASE_ORIGIN}${routePath}`;
	const slug = routePath.replace(/^https?:\/\/[^/]+/, '').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'root';
	const isMac = /studiomac/i.test(routePath);
	const warmupSec = isMac ? MAC_WARMUP_SEC : WARMUP_SEC;

	console.log(`\n=== Verifying ${url} (warmup=${warmupSec}s) ===`);
	const routeAsset = await probeAsset(url, false);

	const netEvents = {
		fetchFailures: [],
		httpErrors: [],
		websockets: [],
		wispWsCreated: false,
		wispWsStatus: null,
		requestsById: new Map(),
	};
	const cdpLogs = [];

	const page = await openPage(browser.endpoint, {
		width: 1440,
		height: 900,
		onEvent(msg) {
			const { method, params } = msg;
			if (method === 'Network.requestWillBeSent') {
				netEvents.requestsById.set(params.requestId, {
					url: params.request?.url || '',
					type: params.type || '',
				});
			} else if (method === 'Network.responseReceived') {
				const status = params.response?.status ?? 0;
				const rUrl = params.response?.url || '';
				if (status >= 400) {
					netEvents.httpErrors.push({ url: rUrl, status, type: params.type || '' });
				}
			} else if (method === 'Network.loadingFailed') {
				const req = netEvents.requestsById.get(params.requestId) || { url: '', type: params.type || '' };
				if (params.type === 'Fetch' || params.type === 'XHR' || req.type === 'Fetch' || req.type === 'XHR') {
					netEvents.fetchFailures.push({
						url: req.url,
						type: params.type || req.type,
						errorText: params.errorText || '',
						canceled: Boolean(params.canceled),
					});
				}
			} else if (method === 'Network.webSocketCreated') {
				const wsUrl = params.url || '';
				netEvents.websockets.push({ requestId: params.requestId, url: wsUrl, status: null });
				if (/wisp/i.test(wsUrl)) netEvents.wispWsCreated = true;
			} else if (method === 'Network.webSocketHandshakeResponseReceived') {
				const hit = netEvents.websockets.find((w) => w.requestId === params.requestId);
				const status = params.response?.status ?? null;
				if (hit) hit.status = status;
				if (hit && /wisp/i.test(hit.url)) netEvents.wispWsStatus = status;
			} else if (method === 'Log.entryAdded') {
				const e = params.entry || {};
				cdpLogs.push(`[Log.${e.level || 'info'}] ${e.text || ''} (${e.source || ''})`);
			}
		},
	});

	await page.send('Network.enable');
	await page.send('Log.enable');
	await page.send('Page.addScriptToEvaluateOnNewDocument', { source: WS_HOOK_SCRIPT });

	const tNav = Date.now();
	try {
		await page.goto(url);

		// Wait up to 45s for runtime to reach running or error
		let bootState = null;
		for (let i = 0; i < 90; i++) {
			await pause(500);
			bootState = await page.eval(SAMPLE_STATE_EXPR).catch(() => null);
			if (!bootState) continue;
			if (!isMac && bootState.runtime) {
				const st = bootState.runtime.stage;
				if (st === 'running' && bootState.runtime.framebufferUpdates > 0) break;
				if (st === 'error' || st === 'exited') break;
			}
			if (isMac && i >= 10) {
				if (/No desktop:|failed|error/i.test(bootState.statusText || '')) break;
				if (!bootState.loaderVisible) break;
			}
		}
		const bootWallMs = Date.now() - tNav;
		console.log(
			`[${slug}] booted in ${bootWallMs}ms: stage=${bootState?.runtime?.stage ?? 'n/a'} fb=${bootState?.runtime?.framebufferUpdates ?? 0} insns=${bootState?.runtime?.instructions ?? 0}`,
		);

		const checkpoints = [];
		const sampleIntervalSec = isMac ? 15 : 20;
		const tWarm0 = Date.now();
		for (;;) {
			const elapsedSec = Math.round((Date.now() - tWarm0) / 1000);
			const st = await page.eval(SAMPLE_STATE_EXPR).catch(() => null);
			const cp = {
				elapsedSec,
				instructions: st?.runtime?.instructions ?? 0,
				fbUpdates: st?.runtime?.framebufferUpdates ?? 0,
				mainNonWhiteAll: st?.mainCanvas?.nonWhiteAll ?? -1,
				mainNonWhite16: st?.mainCanvas?.nonWhite16 ?? -1,
				bodyNonWhiteAll: st?.bodyCanvas?.nonWhiteAll ?? -1,
				bodyNonWhite16: st?.bodyCanvas?.nonWhite16 ?? -1,
				bodyDims: st?.bodyCanvas ? `${st.bodyCanvas.w}x${st.bodyCanvas.h}` : null,
				loaderVisible: st?.loaderVisible ?? null,
				loginModalVisible: st?.loginModalVisible ?? null,
				guestLogCount: st?.runtime?.guestLogCount ?? 0,
				fetchFailuresSoFar: netEvents.fetchFailures.length,
				wispWsCreated: netEvents.wispWsCreated,
			};
			checkpoints.push(cp);
			console.log(
				`[${slug} t=${elapsedSec}s] insns=${cp.instructions} fb=${cp.fbUpdates} mainNw=${cp.mainNonWhiteAll} bodyNw=${cp.bodyNonWhiteAll} (${cp.bodyDims}) logs=${cp.guestLogCount} fetchFail=${cp.fetchFailuresSoFar} wisp=${cp.wispWsCreated}`,
			);
			// Wait until 0x10074 body exceeds 50,000 non-white pixels (with >= 2 checkpoints proving liveness), or until warmupSec
			if (!isMac && checkpoints.length >= 2 && cp.bodyNonWhiteAll > 50000) {
				console.log(`[${slug}] >50,000 body pixel gate met at t=${elapsedSec}s (${cp.bodyNonWhiteAll} px)!`);
				break;
			}
			if (elapsedSec >= warmupSec) break;
			if (!isMac && st?.runtime && (st.runtime.stage === 'error' || st.runtime.stage === 'exited')) break;
			if (isMac && /No desktop:|WebGPU found no graphics adapter/i.test(st?.statusText || '')) break;
			const remainingMs = Math.max(0, warmupSec * 1000 - (Date.now() - tWarm0));
			await pause(Math.min(sampleIntervalSec * 1000, remainingMs));
		}

		const finalState = await page.eval(SAMPLE_STATE_EXPR).catch(() => null);
		const guestLogs = await page
			.eval(`Array.isArray(window.__RBX_STUDIO_RUNTIME__?.guestLogs) ? window.__RBX_STUDIO_RUNTIME__.guestLogs.slice() : []`)
			.catch(() => []);
		const wsHookEvents = await page
			.eval(`Array.isArray(window.__VERIFY_WS_EVENTS__) ? window.__VERIFY_WS_EVENTS__.slice() : []`)
			.catch(() => []);
		const sawWsClose1001 = wsHookEvents.some((w) => w.closeCode === 1001);

		const pngPath = path.join(OUT_DIR, `${slug}-final.png`);
		await page.screenshot(pngPath);

		const lastTwo = checkpoints.slice(-2);
		const insnsRising =
			lastTwo.length >= 2
				? lastTwo[1].instructions > lastTwo[0].instructions
				: (finalState?.runtime?.instructions ?? 0) > (checkpoints[0]?.instructions ?? 0);
		const totalInsnDelta =
			checkpoints.length >= 2
				? checkpoints[checkpoints.length - 1].instructions - checkpoints[0].instructions
				: 0;

		const logScan = scanLogs([...page.console, ...cdpLogs], guestLogs, page.errors);

		const routeReport = {
			route: routePath,
			url,
			routeAsset,
			bootWallMs,
			warmupSec,
			pngPath,
			checkpoints,
			finalState,
			instructions: finalState?.runtime?.instructions ?? 0,
			insnsRising,
			totalInsnDelta,
			fbUpdates: finalState?.runtime?.framebufferUpdates ?? 0,
			mainCanvasNonWhiteAll: finalState?.mainCanvas?.nonWhiteAll ?? -1,
			mainCanvasNonWhite16: finalState?.mainCanvas?.nonWhite16 ?? -1,
			bodyCanvasNonWhiteAll: finalState?.bodyCanvas?.nonWhiteAll ?? -1,
			bodyCanvasNonWhite16: finalState?.bodyCanvas?.nonWhite16 ?? -1,
			bodyPass50k: (finalState?.bodyCanvas?.nonWhiteAll ?? -1) > 50000,
			domContainsLoggingIn: finalState?.domContainsLoggingIn ?? false,
			wispWsCreated: netEvents.wispWsCreated,
			wispWsStatus: netEvents.wispWsStatus,
			websockets: netEvents.websockets,
			wsHookEvents,
			sawWsClose1001,
			fetchFailureCount: netEvents.fetchFailures.length,
			fetchFailures: netEvents.fetchFailures,
			httpErrorCount: netEvents.httpErrors.length,
			httpErrors: netEvents.httpErrors.slice(0, 30),
			logScan,
			guestLogs,
			consoleLines: page.console.slice(),
			pageErrors: page.errors.slice(),
			placeOpen: null,
		};

		if (!isMac && PLACE_OPEN_ROUTE && (routePath === PLACE_OPEN_ROUTE || url === PLACE_OPEN_ROUTE)) {
			await runPlaceOpenAndPanels(page, slug, routeReport);
		}

		return routeReport;
	} finally {
		await page.close().catch(() => {});
	}
}

async function main() {
	console.log(`Live Studio Verification -> ${BASE_ORIGIN} routes=${ROUTES.join(',')} warmup=${WARMUP_SEC}s out=${OUT_DIR}`);
	const runtimeBundle = await probeAsset(`${BASE_ORIGIN}/vibestudio-runtime/vibestudio-runtime.js`, false);
	const authManifest = await probeAsset(`${BASE_ORIGIN}/roblox-studio/auth-snapshot/studio-auth.manifest.json`, true);
	const appManifest = await probeAsset(`${BASE_ORIGIN}/roblox-studio/manifest.json`, true);

	let authManifestMeta = null;
	try {
		const j = JSON.parse(authManifest.text || '{}');
		authManifestMeta = {
			stage: j.stage,
			bakedAt: j.bakedAt,
			authenticatedUser: j.authenticatedUser,
			totalBytes: j.totalBytes,
			rawBytes: j.rawBytes,
			chunkCount: Array.isArray(j.chunks) ? j.chunks.length : 0,
		};
	} catch {
		// ignore
	}
	delete authManifest.text;

	const stagedPlaces = (appManifest.text || '').match(/Places\/[^"]+/g) || [];
	delete appManifest.text;

	console.log('Runtime bundle:', JSON.stringify(runtimeBundle));
	console.log('Auth manifest:', JSON.stringify({ ...authManifest, meta: authManifestMeta }));
	console.log('App manifest Places:', JSON.stringify(stagedPlaces));

	const browser = await launchChromeWithGpu(CDP_PORT, 'studio-live');
	const routeResults = [];
	try {
		for (const r of ROUTES) {
			const res = await verifyRoute(browser, r);
			routeResults.push(res);
		}
	} finally {
		await browser.close();
	}

	const report = {
		timestamp: new Date().toISOString(),
		baseOrigin: BASE_ORIGIN,
		chromeBin: browser.chromeBin,
		chromeVersion: browser.version,
		assets: {
			runtimeBundle,
			authManifest: { ...authManifest, meta: authManifestMeta },
			appManifest: { ...appManifest, stagedPlaces },
		},
		routes: routeResults,
	};

	const reportPath = path.join(OUT_DIR, 'live-verify-report.json');
	fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
	console.log(`\nWrote full report to ${reportPath}`);

	// Print compact human summary table
	console.log('\n=== SUMMARY ===');
	for (const r of routeResults) {
		console.log(
			[
				r.route,
				`http=${r.routeAsset.status}`,
				`stage=${r.finalState?.runtime?.stage ?? r.finalState?.statusText?.slice(0, 40) ?? 'n/a'}`,
				`insns=${r.instructions}`,
				`rising=${r.insnsRising}`,
				`fb=${r.fbUpdates}`,
				`mainNw=${r.mainCanvasNonWhiteAll}`,
				`bodyNw=${r.bodyCanvasNonWhiteAll}`,
				`fetchFail=${r.fetchFailureCount}`,
				`wisp=${r.wispWsCreated}`,
				`gme=${r.logScan.guestMemoryErrorCount}`,
				`crash=${r.logScan.crashCount}`,
				`csp=${r.logScan.cspViolationCount}`,
				`png=${r.pngPath}`,
			].join(' | '),
		);
	}
}

main().catch((err) => {
	console.error('VERIFY FAILED:', err);
	process.exit(1);
});
