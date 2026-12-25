#!/usr/bin/env node
// Headless Chrome (SwiftShader WebGL2) baker for Roblox Studio auth-snapshot.
// Intercepts /vibestudio-runtime/* to serve local dist/vibestudio-runtime/*,
// completes real OAuth login via (663, 500) click on 0x10078, waits for
// PluginLoaderCache + showNativeStartPageWidgets + WebGL2/ANGLE Start Page paint,
// and writes the 24 MiB gzipped HLE1 chunks + studio-auth.manifest.json to
// public/app-bundles/roblox-studio/auth-snapshot/.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

import { startStudioLocalMirror } from './studio-local-mirror.mjs';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const DIST_RUNTIME_DIR = path.join(ROOT, 'dist/vibestudio-runtime');
const MENU_SNAP_DIR = path.join(ROOT, 'public/app-bundles/roblox-studio/menu-snapshot');
const OUT_PUBLIC_DIR = '/home/dev/.cache/vibeos-roblox-studio/auth-snapshot-staging';
const ARTIFACTS_DIR = path.join(ROOT, '.studio-e2e-artifacts');
const RAW_CHUNK_SIZE = 24 * 1024 * 1024;
const CDP_PORT = Number(process.env.CDP_PORT || 9344);
const PROFILE_DIR = `/tmp/vibeos-chrome-bake-${process.pid}`;

fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
fs.mkdirSync(OUT_PUBLIC_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const QT_GUEST_LOG_RE =
	/QSG|scenegraph|qt\.qpa\.gl|QQml|Could not create scene graph|Failed to create OpenGL context|shader compilation failed/i;

function grepQtGuestLogs(logs, limit = 40) {
	if (!Array.isArray(logs)) return [];
	const matched = [];
	for (const entry of logs) {
		if (typeof entry === 'string' && QT_GUEST_LOG_RE.test(entry)) {
			matched.push(entry);
		}
	}
	return matched.slice(-Math.max(1, limit));
}

function sha256Hex(buf) {
	return crypto.createHash('sha256').update(buf).digest('hex');
}

function decodePngRegionStats(pngBuf, region = null) {
	// Quick PNG IDAT decode for 8-bit RGBA/RGB screenshots from CDP
	let pos = 8;
	let width = 0, height = 0, colorType = 6;
	const idats = [];
	while (pos < pngBuf.length) {
		const len = pngBuf.readUInt32BE(pos);
		const type = pngBuf.toString('ascii', pos + 4, pos + 8);
		const data = pngBuf.subarray(pos + 8, pos + 8 + len);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			colorType = data[9];
		} else if (type === 'IDAT') {
			idats.push(data);
		}
		pos += 12 + len;
	}
	const rx = Math.max(0, region ? region.x : 0);
	const ry = Math.max(0, region ? region.y : 260);
	const rxEnd = Math.min(width, region ? region.x + region.w : width);
	const ryEnd = Math.min(height, region ? region.y + region.h : height);
	const bpp = colorType === 6 ? 4 : 3;
	const raw = zlib.inflateSync(Buffer.concat(idats));
	const stride = width * bpp;
	const prev = new Uint8Array(stride);
	const cur = new Uint8Array(stride);
	let nonWhite = 0;
	let spinnerText303030 = 0;
	let spinnerBlue30a0e0 = 0;
	let spinnerBlueSumX = 0;
	let spinnerBlueSumY = 0;
	let greyB0b0b0 = 0;
	let solidBlack = 0;
	let bluePixels = 0;
	const colorCounts = new Map();
	const regionHasher = crypto.createHash('sha256');
	const SPINNER_BLUE_TOL = 24;
	const SPINNER_GRAY_TOL = 16;
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const rowStart = y * (stride + 1) + 1;
		for (let i = 0; i < stride; i++) {
			const x = raw[rowStart + i];
			const a = i >= bpp ? cur[i - bpp] : 0;
			const b = prev[i];
			const c = i >= bpp ? prev[i - bpp] : 0;
			let v = x;
			if (filter === 1) v = (x + a) & 0xff;
			else if (filter === 2) v = (x + b) & 0xff;
			else if (filter === 3) v = (x + ((a + b) >> 1)) & 0xff;
			else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
				const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
				v = (x + pr) & 0xff;
			}
			cur[i] = v;
		}
		if (y >= ry && y < ryEnd) {
			regionHasher.update(cur.subarray(rx * bpp, rxEnd * bpp));
			for (let x = rx; x < rxEnd; x++) {
				const r = cur[x * bpp], g = cur[x * bpp + 1], b = cur[x * bpp + 2];
				if (r < 245 || g < 245 || b < 245) nonWhite++;
				if (Math.abs(r - 0x30) <= SPINNER_GRAY_TOL && Math.abs(g - 0x30) <= SPINNER_GRAY_TOL && Math.abs(b - 0x30) <= SPINNER_GRAY_TOL) {
					spinnerText303030++;
				}
				if (
					(Math.abs(r - 0x30) <= SPINNER_BLUE_TOL && Math.abs(g - 0xa0) <= SPINNER_BLUE_TOL && Math.abs(b - 0xe0) <= SPINNER_BLUE_TOL) ||
					(Math.abs(r - 0x00) <= SPINNER_BLUE_TOL && Math.abs(g - 0xa2) <= SPINNER_BLUE_TOL && Math.abs(b - 0xff) <= SPINNER_BLUE_TOL)
				) {
					spinnerBlue30a0e0++;
					spinnerBlueSumX += x;
					spinnerBlueSumY += y;
				}
				if (Math.abs(r - 0xb0) <= SPINNER_GRAY_TOL && Math.abs(g - 0xb0) <= SPINNER_GRAY_TOL && Math.abs(b - 0xb0) <= SPINNER_GRAY_TOL) {
					greyB0b0b0++;
				}
				if (r === 0 && g === 0 && b === 0) solidBlack++;
				if (b > r + 40 && b > g + 15 && b >= 120) bluePixels++;
				const key = (r << 16) | (g << 8) | b;
				colorCounts.set(key, (colorCounts.get(key) || 0) + 1);
			}
		}
		prev.set(cur);
	}
	const top12Colors = [...colorCounts.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 12)
		.map(([k, cnt]) => ({ hex: '#' + k.toString(16).padStart(6, '0'), count: cnt }));
	return {
		rect: { x: rx, y: ry, w: rxEnd - rx, h: ryEnd - ry },
		regionHash: regionHasher.digest('hex').slice(0, 16),
		nonWhite,
		spinnerText303030,
		spinnerBlue30a0e0,
		spinnerBlueCx: spinnerBlue30a0e0 > 0 ? spinnerBlueSumX / spinnerBlue30a0e0 : null,
		spinnerBlueCy: spinnerBlue30a0e0 > 0 ? spinnerBlueSumY / spinnerBlue30a0e0 : null,
		greyB0b0b0,
		solidBlack,
		bluePixels,
		distinctColors: colorCounts.size,
		top12Colors,
	};
}

class CdpClient {
	constructor(wsUrl) {
		this.ws = new WebSocket(wsUrl);
		this.nextId = 1;
		this.pending = new Map();
		this.handlers = new Map();
		this.ready = new Promise((resolve, reject) => {
			this.ws.addEventListener('open', resolve);
			this.ws.addEventListener('error', reject);
		});
		this.ws.addEventListener('message', (ev) => {
			const msg = JSON.parse(String(ev.data));
			if (msg.id && this.pending.has(msg.id)) {
				const { resolve, reject } = this.pending.get(msg.id);
				this.pending.delete(msg.id);
				if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
				else resolve(msg.result);
			} else if (msg.method && this.handlers.has(msg.method)) {
				for (const fn of this.handlers.get(msg.method)) fn(msg.params);
			}
		});
	}
	on(method, fn) {
		if (!this.handlers.has(method)) this.handlers.set(method, []);
		this.handlers.get(method).push(fn);
	}
	send(method, params = {}, timeoutMs = 30000) {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				if (this.pending.has(id)) {
					this.pending.delete(id);
					reject(new Error(`CDP timeout (${timeoutMs}ms) for ${method}`));
				}
			}, timeoutMs);
			this.pending.set(id, {
				resolve: (v) => { clearTimeout(timer); resolve(v); },
				reject: (e) => { clearTimeout(timer); reject(e); },
			});
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}
	close() { try { this.ws.close(); } catch {} }
}

async function main() {
	const tStart = Date.now();
	console.log(`[chrome-bake] loadavg start: ${os.loadavg().map((v) => v.toFixed(2)).join(', ')}`);
	const runtimeJsPath = path.join(DIST_RUNTIME_DIR, 'vibestudio-runtime.js');
	const runtimeSha = sha256Hex(fs.readFileSync(runtimeJsPath));
	console.log(`[chrome-bake] local dist/vibestudio-runtime.js sha256=${runtimeSha}`);

	const useLocalMirror = process.argv.includes('--local-mirror');
	let localMirror = null;
	let baseUrl = (process.env.BAKE_BASE_URL || 'https://roblox.in.net').replace(/\/+$/, '');
	let brave = null;
	let cdp = null;
	try {
		if (useLocalMirror) {
			localMirror = await startStudioLocalMirror({
				host: '127.0.0.1',
				port: 0,
				rootDir: ROOT,
			});
			baseUrl = localMirror.baseUrl.replace(/\/+$/, '');
			console.log(`[chrome-bake] local mirror listening on ${baseUrl}`);
		}

		brave = spawn('/opt/brave.com/brave/brave', [
			'--headless=new',
			'--no-sandbox',
			'--disable-dev-shm-usage',
			'--disable-gpu-sandbox',
			'--enable-unsafe-swiftshader',
			'--use-angle=swiftshader-webgl',
			'--window-size=1440,900',
			`--remote-debugging-port=${CDP_PORT}`,
			`--user-data-dir=${PROFILE_DIR}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--mute-audio',
			'about:blank',
		], { stdio: 'ignore' });

		let wsUrl = '';
		for (let i = 0; i < 40; i++) {
			await sleep(250);
			try {
				const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
				const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
				if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
			} catch {}
		}
		if (!wsUrl) throw new Error('Chrome CDP target did not appear');

		cdp = new CdpClient(wsUrl);
		await cdp.ready;
		await cdp.send('Page.enable');
		await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
			source: 'window.__VIBEOS_WINNET_DEBUG__ = true;',
		});
		await cdp.send('Runtime.enable');
		await cdp.send('Network.enable');
		await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
		await cdp.send('Fetch.enable', {
			patterns: [
				{ urlPattern: `${baseUrl}/vibestudio-runtime/*`, requestStage: 'Request' },
				{ urlPattern: `${baseUrl}/roblox-studio/menu-snapshot/*`, requestStage: 'Request' },
				{ urlPattern: `${baseUrl}/vibedos-wasm/*`, requestStage: 'Request' },
				{ urlPattern: `${baseUrl}/catalogs/*`, requestStage: 'Request' },
				{ urlPattern: `${baseUrl}/roblox-studio/manifest.json`, requestStage: 'Request' },
				{ urlPattern: `${baseUrl}/roblox-studio/chunks/*`, requestStage: 'Request' },
			],
		});

		let fetched150IconsCount = 0;
		const fetched150IconUrls = [];
		const guestHttpLog = [];
		const loggedReqIds = new Set();
		cdp.on('Network.responseReceived', (p) => {
			const u = p?.response?.url || '';
			const status = p?.response?.status || 0;
			const mime = p?.response?.mimeType || '';
			const reqId = p?.requestId || '';
			if (status === 200 && /\/universes\/icons\b/i.test(u) && /[?&]size=150x150(?:&|$)/i.test(u)) {
				fetched150IconsCount++;
				if (fetched150IconUrls.length < 10) fetched150IconUrls.push(u);
			}
			// Capture guest HTTP traffic (skip local runtime/snapshot chunks and static font/wasm blobs)
			if (
				u &&
				!u.includes('/vibestudio-runtime/') &&
				!u.includes('/menu-snapshot/') &&
				!u.includes('/os-wasm/') &&
				!u.startsWith('data:') &&
				!u.startsWith('blob:')
			) {
				const entry = {
					t: Number(((Date.now() - tStart) / 1000).toFixed(1)),
					status,
					mime,
					url: u,
					len: p?.response?.encodedDataLength ?? 0,
				};
				guestHttpLog.push(entry);
				console.log(`[chrome-bake http ${entry.t}s] ${status} ${mime} ${u}`);
				if (/gametemplates|universes\/icons|oauth|login|assetdelivery|thumbnails|rbxcdn|tr\.rbxcdn/i.test(u) && reqId && !loggedReqIds.has(reqId)) {
					loggedReqIds.add(reqId);
					if (/gametemplates/i.test(u)) {
						void cdp.send('Network.getResponseBody', { requestId: reqId }, 5000).then((bodyRes) => {
							const rawBody = bodyRes?.base64Encoded
								? Buffer.from(bodyRes.body || '', 'base64').toString('utf8')
								: String(bodyRes?.body || '');
							let itemCount = null;
							try {
								const j = JSON.parse(rawBody);
								if (Array.isArray(j?.data)) itemCount = j.data.length;
								else if (Array.isArray(j)) itemCount = j.length;
							} catch {}
							console.log(`[chrome-bake gametemplates-body] status=${status} bytes=${rawBody.length} items=${itemCount} preview=${rawBody.slice(0, 400)}`);
						}).catch((e) => {
							console.log(`[chrome-bake gametemplates-body-err] ${e.message}`);
						});
					}
				}
			}
		});
		cdp.on('Network.loadingFailed', (p) => {
			if (p?.errorText) {
				console.log(`[chrome-bake http-fail ${((Date.now() - tStart) / 1000).toFixed(1)}s] reqId=${p.requestId} err=${p.errorText} blocked=${p.blockedReason || ''}`);
			}
		});
		cdp.on('Runtime.exceptionThrown', (p) => {
			console.log('[chrome-bake] PAGE EXCEPTION:', JSON.stringify(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || p));
		});
		cdp.on('Runtime.consoleAPICalled', (p) => {
			const txt = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
			if (!txt) return;
			if (
				p.type === 'error' ||
				p.type === 'warning' ||
				/\[winNet #|\[startpage-resume\]|\[vibestudio\]|\[studio-guest\]|showNativeStartPageWidgets|Cannot show start page|gametemplates|QQuick|QSG|QQml|eglSwapBuffers|eglCreateWindowSurface|AuthorizationController|Login error|OAuth/i.test(txt)
			) {
				console.log(`[chrome-bake] console.${p.type}: ${txt.slice(0, 320)}`);
			}
		});
		cdp.on('Fetch.requestPaused', async (params) => {
			try {
				const u = new URL(params.request.url);
				let localPath = '';
				let rel = '';
				if (u.pathname.startsWith('/vibestudio-runtime/')) {
					rel = u.pathname.replace(/^\/vibestudio-runtime\//, '');
					localPath = path.join(DIST_RUNTIME_DIR, rel);
				} else if (u.pathname.startsWith('/roblox-studio/menu-snapshot/')) {
					rel = u.pathname.replace(/^\/roblox-studio\/menu-snapshot\//, '');
					localPath = path.join(MENU_SNAP_DIR, rel);
				} else if (u.pathname.startsWith('/vibedos-wasm/')) {
					rel = u.pathname.replace(/^\/vibedos-wasm\//, '');
					localPath = path.join(ROOT, 'dist/vibedos-wasm', rel);
				} else if (u.pathname.startsWith('/catalogs/')) {
					rel = u.pathname.replace(/^\/catalogs\//, '');
					localPath = path.join(ROOT, 'dist/catalogs', rel);
				} else if (u.pathname === '/roblox-studio/manifest.json') {
					rel = 'manifest.json';
					localPath = '/home/dev/.cache/vibeos-roblox-studio/bundle/manifest.json';
				} else if (u.pathname.startsWith('/roblox-studio/chunks/')) {
					rel = u.pathname.replace(/^\/roblox-studio\/chunks\//, '');
					localPath = path.join('/home/dev/.cache/vibeos-roblox-studio/bundle/chunks', rel);
				}
				if (localPath && fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
					const body = fs.readFileSync(localPath);
					const ct = rel.endsWith('.css')
						? 'text/css'
						: rel.endsWith('.json')
							? 'application/json'
							: rel.endsWith('.wasm')
								? 'application/wasm'
								: rel.endsWith('.gz') || rel.endsWith('.br') || u.pathname.startsWith('/roblox-studio/chunks/')
									? 'application/octet-stream'
									: 'application/javascript; charset=utf-8';
					if (!u.pathname.startsWith('/roblox-studio/chunks/')) {
						console.log(`[chrome-bake] intercepted ${u.pathname} (${body.length}B)`);
					}
					if (rel === 'studio-menu.manifest.json') {
						try {
							const mm = JSON.parse(body.toString('utf8'));
							console.log(`[chrome-bake] verified local menu-snapshot manifest: stage=${mm.stage} rawBytes=${mm.rawBytes} qtOpenGl=${mm.qtOpenGl ?? null} qtQuickBackend=${mm.qtQuickBackend ?? null} glContextInitCalls=${mm.glContextInitCalls ?? null}`);
						} catch {}
					}
					await cdp.send('Fetch.fulfillRequest', {
						requestId: params.requestId,
						responseCode: 200,
						responseHeaders: [
							{ name: 'Content-Type', value: ct },
							{ name: 'Cache-Control', value: 'no-store' },
							{ name: 'Access-Control-Allow-Origin', value: '*' },
						],
						body: body.toString('base64'),
					});
					return;
				}
			} catch (e) {
				console.log('[chrome-bake] fetch intercept err:', e.message);
			}
			try { await cdp.send('Fetch.continueRequest', { requestId: params.requestId }); } catch {}
		});

		const snapArg = process.argv.find((a) => a.startsWith('--snapshot='))?.slice('--snapshot='.length) || 'menu';
		const stageArg = process.argv.find((a) => a.startsWith('--stage='))?.slice('--stage='.length) || 'final';
		const qsgLoopArg = process.argv.find((a) => a.startsWith('--qsg-render-loop='))?.slice('--qsg-render-loop='.length) || '';
		const noExportArg = process.argv.includes('--no-export');
		const outPngArg = process.argv.find((a) => a.startsWith('--out-png='))?.slice('--out-png='.length) || '';
		if (stageArg !== 'final' && stageArg !== 'intermediate') {
			throw new Error(`Invalid --stage=${stageArg}; expected final or intermediate`);
		}
		const qsgParam = qsgLoopArg ? `&qsg_render_loop=${encodeURIComponent(qsgLoopArg)}` : '';
		const url = `${baseUrl}/studiowin?snapshot=${snapArg}${qsgParam}&t=${Date.now()}`;
		console.log(`[chrome-bake] navigating to ${url} (stage=${stageArg}${qsgLoopArg ? ` qsgRenderLoop=${qsgLoopArg}` : ''}${noExportArg ? ' noExport=true' : ''})`);
		await cdp.send('Page.navigate', { url });

		let loginAttempts = 0;
		const LOGIN_OFFSETS = [
			[183, 121],
			[240, 121],
			[183, 135],
			[120, 121],
			[240, 135],
		];
		let seenGuid = snapArg === 'auth';
		let seenPreloaded = snapArg === 'auth';
		let seenPluginsPrepared = snapArg === 'auth';
		let seenShowStartPage = snapArg === 'auth';
		let prevQLen = Infinity;
		let qLenAtWaitExit = null;
		let spinnerSample0 = null;
		let regionSample0 = null;
		let spinnerFrozen = false;
		let spinnerFallbackFired = false;
		let regionChanged = false;
		let baked = false;
		let lastState = null;
		let lastLowerNw = 0;
		let lastGateStats = null;
		let startPageLogLine = null;
		let startPageLogSec = null;
		let showStartPageCount = 0;
		let lastTransitionSec = null;
		let firstModelPopulatedSec = null;
		let fbAtStartPage = null;
		const maxSecArg = process.argv.find((a) => a.startsWith('--max-sec='));
		const MAX_SEC = maxSecArg ? Math.max(60, Number(maxSecArg.slice('--max-sec='.length)) || 1200) : 1200;
		let firstGlSwapInsn = null;
		let firstGlDrawInsn = null;
		let seenGuestLogCount = 0;
		let lastEglHwndsKey = '';

		while ((Date.now() - tStart) / 1000 < MAX_SEC) {
			await sleep(5000);
			const elapsed = (Date.now() - tStart) / 1000;
			let st = null;
			try {
				const res = await cdp.send('Runtime.evaluate', {
					expression: `(() => {
						const d = window.__RBX_STUDIO_RUNTIME__;
						if (!d) return null;
						const bs = typeof d.getBakeState === 'function' ? d.getBakeState() : null;
						const gl = typeof d.getWebGL2Stats === 'function' ? d.getWebGL2Stats() : null;
						const egl = typeof d.getEglStats === 'function' ? d.getEglStats() : null;
						const wt = typeof d.getWindowTree === 'function' ? d.getWindowTree() : null;
						const visWins = [];
						const allWins = [];
						const walkWins = (nodes, ox, oy) => {
							for (const w of nodes || []) {
								const r = w.rect || { left: 0, top: 0, right: 0, bottom: 0 };
								const absRect = { left: ox + r.left, top: oy + r.top, right: ox + r.right, bottom: oy + r.bottom };
								allWins.push({
									hwnd: '0x' + (w.hwnd >>> 0).toString(16),
									parent: '0x' + ((w.parentHwnd || 0) >>> 0).toString(16),
									cls: w.className || '',
									text: w.text || '',
									vis: Boolean(w.visible),
									x: absRect.left,
									y: absRect.top,
									w: Math.max(0, r.right - r.left),
									h: Math.max(0, r.bottom - r.top),
								});
								if (w.visible) {
									visWins.push({ hwnd: w.hwnd, cls: w.className || '', text: w.text, rect: absRect });
								}
								if (w.children && w.children.length > 0) walkWins(w.children, absRect.left, absRect.top);
							}
						};
						walkWins(wt && wt.windows ? wt.windows : [], 0, 0);
						const qvDomEl = document.querySelector('[data-hwnd="65652"] canvas') || document.querySelector('[data-hwnd="65652"]');
						const qvDomRect = qvDomEl ? qvDomEl.getBoundingClientRect() : null;
						if (qvDomRect && qvDomRect.width > 0 && qvDomRect.height > 0) {
							const idx74 = visWins.findIndex((w) => w.hwnd === 0x10074);
							const domEntry = {
								hwnd: 0x10074,
								text: 'RobloxStudio',
								rect: {
									left: Math.round(qvDomRect.left),
									top: Math.round(qvDomRect.top),
									right: Math.round(qvDomRect.right),
									bottom: Math.round(qvDomRect.bottom),
								},
							};
							if (idx74 >= 0) visWins[idx74] = domEntry;
							else visWins.push(domEntry);
						}
						return {
							stage: d.stage,
							error: d.error,
							fbUpdates: d.framebufferUpdates,
							lastOAuth: d.lastOAuthDelivery,
							guestLogsCount: (d.guestLogs || []).length,
							newGuestLogs: (d.guestLogs || []).slice(${seenGuestLogCount}),
							lastLog: (d.guestLogs || []).slice(-1)[0] || '',
							lastLogs: (d.guestLogs || []).slice(-25),
							hasGuid: (d.guestLogs || []).some(l => l.includes('Logged in User GUID')),
							hasPluginsPreloaded: (d.guestLogs || []).some(l => l.includes('PluginLoaderCache: All plugins are preloaded')),
							has6PluginsPrepared: (d.guestLogs || []).some(l => /plugins prepared/i.test(l)),
							hasShowStartPage: (d.guestLogs || []).some(l => l.includes('showNativeStartPageWidgets')),
							showStartPageLines: (d.guestLogs || []).filter(l => l.includes('showNativeStartPageWidgets')),
							showStartPageLine: (d.guestLogs || []).find(l => l.includes('showNativeStartPageWidgets')) || null,
							retriggerFired: Boolean(
								d.startPageResume?.triggered ||
								d.startPageRetriggered ||
								(d.guestLogs || []).some(l => /showStartPage.*retrigger|re-trigger.*showStartPage/i.test(l)),
							),
							startPageResume: d.startPageResume ?? null,
							hasTriggerFn: typeof d.triggerStartPageResume === 'function',
							savingCookiesLine: (d.guestLogs || []).find(l => /Saving cached cookies|CredWriteW|RobloxStudioAuth/i.test(l)) || null,
							hasPatchErr: (d.guestLogs || []).some(l => l.includes('No verified patch could be loaded')),
							hasLocErr: (d.guestLogs || []).some(l => l.includes('CoreScriptLocalization.csv')),
							bs,
							gl,
							egl,
							visWins,
							allWins,
						};
					})()`,
					returnByValue: true,
				}, 15000);
				st = res?.result?.value || null;
			} catch (e) {
				console.log(`[chrome-bake ${elapsed.toFixed(0)}s] eval timeout/err: ${e.message}`);
				continue;
			}
			if (!st) {
				console.log(`[chrome-bake ${elapsed.toFixed(0)}s] waiting for __RBX_STUDIO_RUNTIME__...`);
				continue;
			}
			lastState = st;
			if (Array.isArray(st.newGuestLogs) && st.newGuestLogs.length > 0) {
				for (const line of st.newGuestLogs) {
					console.log(`[chrome-bake flog ${elapsed.toFixed(1)}s] ${String(line).slice(0, 320)}`);
				}
				seenGuestLogCount = st.guestLogsCount;
			}
			if (st.egl) {
				const hwKey = JSON.stringify({
					surf: (st.egl.eglCreateWindowSurfaceHwnds || []).map((h) => '0x' + (h >>> 0).toString(16)),
					swap: (st.egl.eglSwapBuffersHwnds || []).map((h) => '0x' + (h >>> 0).toString(16)),
				});
				if (hwKey !== lastEglHwndsKey) {
					lastEglHwndsKey = hwKey;
					console.log(`[chrome-bake ${elapsed.toFixed(1)}s] EGL_HWNDS=${hwKey}`);
				}
			}
			if (st.hasGuid) seenGuid = true;
			if (st.hasPluginsPreloaded) seenPreloaded = true;
			if (st.has6PluginsPrepared) seenPluginsPrepared = true;
			const curStartPageCount = Array.isArray(st.showStartPageLines) ? st.showStartPageLines.length : (st.hasShowStartPage ? 1 : 0);
			if (curStartPageCount > showStartPageCount) {
				showStartPageCount = curStartPageCount;
				lastTransitionSec = Math.round(elapsed * 10) / 10;
				if (!seenShowStartPage) {
					seenShowStartPage = true;
					startPageLogLine = st.showStartPageLine;
					startPageLogSec = lastTransitionSec;
					fbAtStartPage = st.fbUpdates;
				}
				console.log(`[chrome-bake ${elapsed.toFixed(1)}s] TRANSITION LOG (#${showStartPageCount}): ${st.showStartPageLines?.[curStartPageCount - 1] || st.showStartPageLine}`);
			}
			if (st.retriggerFired && (!lastTransitionSec || elapsed > lastTransitionSec)) {
				lastTransitionSec = Math.round(elapsed * 10) / 10;
			}
			const loginWin = st.visWins.find((w) => {
				const rw = w.rect ? w.rect.right - w.rect.left : 0;
				const rh = w.rect ? w.rect.bottom - w.rect.top : 0;
				return rw >= 460 && rw <= 500 && rh >= 160 && rh <= 190 && /Roblox Studio/i.test(w.text || '');
			});
			if (loginWin && !seenGuid && loginAttempts < LOGIN_OFFSETS.length) {
				// Locate 0x10080/0x10078 by its actual live DOM getBoundingClientRect() and find
				// the centroid of the blue "Login via Browser" button pixels inside its canvas.
				const loginTargetRes = await cdp.send('Runtime.evaluate', {
					returnByValue: true,
					expression: `(() => {
						const hwndDec = String(${loginWin.hwnd});
						const el = document.querySelector('[data-hwnd="' + hwndDec + '"] canvas')
							|| document.querySelector('[data-hwnd="' + hwndDec + '"]');
						if (!el) return null;
						const r = el.getBoundingClientRect();
						const c = el.tagName === 'CANVAS' ? el : el.querySelector('canvas');
						let bx = r.left + Math.round(r.width * 0.38);
						let by = r.top + Math.round(r.height * 0.70);
						let blueFound = 0;
						if (c && c.width > 0 && c.height > 0) {
							const ctx = c.getContext('2d', { willReadFrequently: true });
							if (ctx) {
								const data = ctx.getImageData(0, 0, c.width, c.height).data;
								let sx = 0, sy = 0;
								for (let y = 0; y < c.height; y++) {
									for (let x = 0; x < c.width; x++) {
										const i = (y * c.width + x) * 4;
										const R = data[i], G = data[i+1], B = data[i+2];
										if (B >= 150 && B > R + 40 && G >= 70) {
											sx += x; sy += y; blueFound++;
										}
									}
								}
								if (blueFound >= 200) {
									bx = Math.round(r.left + (sx / blueFound) * (r.width / c.width));
									by = Math.round(r.top + (sy / blueFound) * (r.height / c.height));
								}
							}
						}
						return {
							domRect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
							cx: bx,
							cy: by,
							blueFound,
						};
					})()`,
				}, 10000);
				const lt = loginTargetRes?.result?.value;
				if (lt && lt.domRect && lt.domRect.w > 0) {
					const fx = lt.domRect.x + 20, fy = lt.domRect.y + 20;
					const cx = lt.cx, cy = lt.cy;
					loginAttempts++;
					const tClick = Date.now();
					console.log(`[chrome-bake ${elapsed.toFixed(0)}s] attempt #${loginAttempts}: 0x${loginWin.hwnd.toString(16)} domRect=(${lt.domRect.x},${lt.domRect.y},${lt.domRect.w}x${lt.domRect.h}) bluePixels=${lt.blueFound} -> focus (${fx},${fy}) click (${cx},${cy})`);
					await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: fx, y: fy });
					await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: fx, y: fy, button: 'left', clickCount: 1 });
					await sleep(60);
					await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: fx, y: fy, button: 'left', clickCount: 1 });
					await sleep(100);
					await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
					await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
					await sleep(80);
					await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
					// Short 1s poll loop (up to 15s) waiting for login dialog to close or OAuth GUID.
					for (let wIdx = 0; wIdx < 15; wIdx++) {
						await sleep(1000);
						const chk = await cdp.send('Runtime.evaluate', {
							returnByValue: true,
							expression: `(() => {
								const d = window.__RBX_STUDIO_RUNTIME__;
								const wt = d && typeof d.getWindowTree === 'function' ? d.getWindowTree() : null;
								let stillVis = false;
								const walk = (arr) => { for (const w of arr || []) { if (w.hwnd === ${loginWin.hwnd} && w.visible) stillVis = true; if (w.children) walk(w.children); } };
								if (wt && wt.windows) walk(wt.windows);
								const hasGuid = Boolean(d && (d.guestLogs || []).some(l => l.includes('Logged in User GUID')));
								return { stillVis, hasGuid };
							})()`,
						}, 5000).catch(() => null);
						const cv = chk?.result?.value;
						if (cv && (!cv.stillVis || cv.hasGuid)) {
							console.log(`[chrome-bake ${((Date.now() - tStart) / 1000).toFixed(1)}s] LOGIN DIALOG CLOSED after attempt #${loginAttempts} in ${((Date.now() - tClick) / 1000).toFixed(1)}s (stillVis=${cv.stillVis} hasGuid=${cv.hasGuid})`);
							if (cv.hasGuid) seenGuid = true;
							break;
						}
					}
				}
			}
			const bs = st.bs || {};
			const guiInCond = bs.guiEip >= 0x00bed106 && bs.guiEip <= 0x00bed126;
			const qLen = bs.msgQueueLen || 0;
			if (seenPreloaded && !guiInCond && qLenAtWaitExit === null) qLenAtWaitExit = qLen;
			const qDelta = qLen - prevQLen;
			prevQLen = qLen;
			const glActive = Boolean(st.gl?.active);
			const glDraws = st.gl?.drawCallCount ?? 0;
			const glSwaps = st.gl?.swapCount ?? 0;
			const glShaders = st.gl?.shaderCompileCount ?? 0;
			const egl = st.egl;
			const eglErrCount = egl
				? (egl.lastEglError && egl.lastEglError !== 0x3000 ? 1 : 0) +
					(egl.lastGlError ? 1 : 0) +
					(Array.isArray(egl.shaderCompileErrors) ? egl.shaderCompileErrors.length : 0)
				: 0;
			const eglSummary = egl
				? `egl(ini=${egl.eglInitializeCount ?? 0},surf=${egl.eglCreateWindowSurfaceCount ?? 0},mc=${egl.eglMakeCurrentCount ?? 0},dr=${egl.drawCount ?? 0},sw=${egl.eglSwapBuffersCount ?? 0},sh=${egl.shaderCompileCount ?? 0},err=${eglErrCount})`
				: 'egl=off';
			if (glDraws > 0 && firstGlDrawInsn === null) {
				firstGlDrawInsn = bs.instructionCount || 0;
				console.log(`[chrome-bake ${elapsed.toFixed(1)}s] FIRST NON-ZERO gl.drawCallCount=${glDraws} at insns=${firstGlDrawInsn}`);
			}
			if (glSwaps > 0 && firstGlSwapInsn === null) {
				firstGlSwapInsn = bs.instructionCount || 0;
				console.log(`[chrome-bake ${elapsed.toFixed(1)}s] FIRST NON-ZERO gl.swapCount=${glSwaps} at insns=${firstGlSwapInsn}`);
			}
			console.log(
				`[chrome-bake ${elapsed.toFixed(0)}s] stage=${st.stage} insns=${bs.instructionCount || 0} guiEip=0x${(bs.guiEip || 0).toString(16)} gfxMode=${bs.cachedGfxMode} fb=${st.fbUpdates} qLen=${qLen} qDelta=${Number.isFinite(qDelta) ? qDelta : 0} wins=${st.visWins.length}/${(st.allWins || []).length} gl=${glActive ? `active(sh=${glShaders},dr=${glDraws},sw=${glSwaps})` : 'off'} ${eglSummary} guid=${st.hasGuid} preloaded=${st.hasPluginsPreloaded} startPage=${st.hasShowStartPage} patchErr=${st.hasPatchErr} locErr=${st.hasLocErr} load=${os.loadavg()[0].toFixed(2)}`,
			);
			if (st.allWins && (st.allWins.length !== (globalThis.__lastAllWinsCount || 0) || (egl?.eglCreateWindowSurfaceCount ?? 0) !== (globalThis.__lastEglSurfCount || 0))) {
				globalThis.__lastAllWinsCount = st.allWins.length;
				globalThis.__lastEglSurfCount = egl?.eglCreateWindowSurfaceCount ?? 0;
				console.log(`[chrome-bake ${elapsed.toFixed(0)}s] allWins=${JSON.stringify(st.allWins)}`);
			}
			if ((egl?.eglSwapBuffersCount ?? 0) >= 1 && !globalThis.__savedFirstEglSwapPng) {
				globalThis.__savedFirstEglSwapPng = true;
				try {
					const shot1 = await cdp.send('Page.captureScreenshot', { format: 'png' }, 20000);
					const buf1 = Buffer.from(shot1.data, 'base64');
					const p1 = path.join(ARTIFACTS_DIR, 'chrome-bake-prelogin.png');
					fs.writeFileSync(p1, buf1);
					const px1 = decodePngRegionStats(buf1, null);
					const domInfo = await cdp.send('Runtime.evaluate', {
						expression: `JSON.stringify(Array.from(document.querySelectorAll('[data-hwnd]')).map(el => ({ hwnd: el.getAttribute('data-hwnd'), cls: el.className, r: el.getBoundingClientRect().toJSON(), canvases: el.querySelectorAll('canvas').length })))`,
						returnByValue: true,
					}, 10000);
					console.log(`[chrome-bake ${elapsed.toFixed(1)}s] FIRST_EGL_SWAP_PNG=${p1} distinctColors=${px1.distinctColors} top=${JSON.stringify(px1.topColors?.slice(0, 6))} dom=${domInfo.result?.value}`);
				} catch (e1) {
					console.log(`[chrome-bake] FIRST_EGL_SWAP_PNG_ERR=${e1.message}`);
				}
			}
			if ((egl?.eglCreateWindowSurfaceCount ?? 0) >= 2 && !globalThis.__loggedSecondEglSurfDom) {
				globalThis.__loggedSecondEglSurfDom = true;
				try {
					const dom2 = await cdp.send('Runtime.evaluate', {
						expression: `JSON.stringify(Array.from(document.querySelectorAll('[data-hwnd]')).map(el => { const cs = Array.from(el.querySelectorAll(':scope > canvas')).map(c => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight, conn: c.isConnected })); return { hwnd: el.getAttribute('data-hwnd'), hex: '0x' + Number(el.getAttribute('data-hwnd')).toString(16), cls: el.className, r: el.getBoundingClientRect().toJSON(), directCanvases: cs, totalCanvases: el.querySelectorAll('canvas').length, conn: el.isConnected }; }))`,
						returnByValue: true,
					}, 10000);
					console.log(`[chrome-bake ${elapsed.toFixed(1)}s] SECOND_EGL_SURF_DOM=${dom2.result?.value}`);
				} catch (e2) {
					console.log(`[chrome-bake] SECOND_EGL_SURF_DOM_ERR=${e2.message}`);
				}
			}
			if (bs.exited) {
				console.log('[chrome-bake] guestLogs tail:', JSON.stringify(st.lastLogs || [], null, 2));
				throw new Error(`Guest exited early with exitCode=${bs.exitCode} at insns=${bs.instructionCount} guiEip=0x${(bs.guiEip || 0).toString(16)}`);
			}
			if (st.stage === 'error') {
				throw new Error(`Runtime stage=error at ${elapsed.toFixed(0)}s: ${st.error || 'unknown'}`);
			}
			if (seenShowStartPage && (seenPreloaded || snapArg === 'menu') && !guiInCond && bs.cachedGfxMode !== 9 && qDelta <= 50 && (st.fbUpdates > 60 || snapArg === 'auth')) {
				let shot;
				try {
					shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 45000);
				} catch (shotErr) {
					console.log(`[chrome-bake ${elapsed.toFixed(0)}s] screenshot timeout/err (continuing): ${shotErr.message}`);
					continue;
				}
				const pngBuf = Buffer.from(shot.data, 'base64');
				const pngPath = path.join(ARTIFACTS_DIR, 'chrome-bake-startpage.png');
				fs.writeFileSync(pngPath, pngBuf);
				const qvWin =
					st.visWins.find((w) => /OwnDC/i.test(w.cls || '') && w.rect && (w.rect.right - w.rect.left) >= 800) ||
					st.visWins.find((w) => w.hwnd === 0x10074);
				const qvW = qvWin && qvWin.rect ? Math.max(1, qvWin.rect.right - qvWin.rect.left) : 0;
				const qvH = qvWin && qvWin.rect ? Math.max(1, qvWin.rect.bottom - qvWin.rect.top) : 0;
				const cardRegion = qvWin && qvWin.rect
					? { x: Math.max(0, qvWin.rect.left), y: Math.max(0, qvWin.rect.top + 260), w: qvW, h: Math.max(1, qvH - 260) }
					: null;
				// Separate card-grid region below the Start Page header and right of the left sidebar.
				const cardGridRegion = qvWin && qvWin.rect
					? { x: Math.max(0, qvWin.rect.left + 252), y: Math.max(0, qvWin.rect.top + 280), w: Math.max(1, qvW - 252), h: Math.max(1, qvH - 280) }
					: null;
				const sidebarRegion = qvWin && qvWin.rect
					? { x: Math.max(0, qvWin.rect.left), y: Math.max(0, qvWin.rect.top + 230), w: Math.max(1, Math.min(252, qvW)), h: Math.max(1, qvH - 230) }
					: null;
				const px = decodePngRegionStats(pngBuf, cardRegion);
				const gridPx = decodePngRegionStats(pngBuf, cardGridRegion);
				const sidebarPx = decodePngRegionStats(pngBuf, sidebarRegion);
				lastLowerNw = px.nonWhite;
				if (gridPx.spinnerBlue30a0e0 > 0) {
					if (!spinnerSample0) {
						spinnerSample0 = { t: elapsed, cx: gridPx.spinnerBlueCx, cy: gridPx.spinnerBlueCy };
					} else if (elapsed - spinnerSample0.t >= 10) {
						const dist = Math.hypot((gridPx.spinnerBlueCx ?? 0) - (spinnerSample0.cx ?? 0), (gridPx.spinnerBlueCy ?? 0) - (spinnerSample0.cy ?? 0));
						if (dist < 1) spinnerFrozen = true;
					}
				} else {
					// Spinner is completely gone in the center/right card region; clear any pre-transition frozen latch.
					spinnerFrozen = false;
				}
				if (!regionSample0) {
					regionSample0 = { t: elapsed, hash: px.regionHash };
				} else if (elapsed - regionSample0.t >= 10 && px.regionHash !== regionSample0.hash) {
					regionChanged = true;
				}
				const shouldScanRam =
					sidebarPx.nonWhite >= 100000 ||
					px.nonWhite >= 40000;
				const templateCheckRes = await cdp.send('Runtime.evaluate', {
					expression: `(() => {
						const d = window.__RBX_STUDIO_RUNTIME__;
						const sr = d?.startPageResume;
						const txt = (document.body?.innerText || '') + ' ' + ((d?.guestLogs || []).join(' '));
						const hasBaseplate = /Baseplate/.test(txt);
						const hasClassicBaseplate = /Classic Baseplate/.test(txt);
						const has1818 = /\\b1818\\b/.test(txt);
						const has189707 = /\\b189707\\b/.test(txt);
						let utf16BaseplateHits = sr ? Math.max(sr.utf16BaseplateBefore || 0, sr.utf16BaseplateAfter || 0) : 0;
						let utf16ClassicBaseplateHits = sr ? Math.max(sr.utf16ClassicBaseplateBefore || 0, sr.utf16ClassicBaseplateAfter || 0) : 0;
						let cookieRamHits = 0;
						if (${shouldScanRam} && typeof d?.exportHleSnapshot === 'function') {
							const bytes = d.exportHleSnapshot();
								const countUtf16 = (str) => {
									const pat = new Uint8Array(str.length * 2);
									for (let i = 0; i < str.length; i++) {
										const c = str.charCodeAt(i);
										pat[i * 2] = c & 0xff;
										pat[i * 2 + 1] = (c >> 8) & 0xff;
									}
									let hits = 0;
									const p0 = pat[0], p1 = pat[1], plen = pat.length;
									for (let i = 0, end = bytes.length - plen; i <= end; i++) {
										if (bytes[i] === p0 && bytes[i + 1] === p1) {
											let ok = true;
											for (let j = 2; j < plen; j++) {
												if (bytes[i + j] !== pat[j]) { ok = false; break; }
											}
											if (ok) { hits++; i += plen - 1; }
										}
									}
									return hits;
								};
								const countAscii = (str) => {
									const plen = str.length;
									const p0 = str.charCodeAt(0), p1 = str.charCodeAt(1);
									let hits = 0;
									for (let i = 0, end = bytes.length - plen; i <= end; i++) {
										if (bytes[i] === p0 && bytes[i + 1] === p1) {
											let ok = true;
											for (let j = 2; j < plen; j++) {
												if (bytes[i + j] !== str.charCodeAt(j)) { ok = false; break; }
											}
											if (ok) { hits++; i += plen - 1; }
										}
									}
									return hits;
								};
								utf16BaseplateHits = countUtf16('Baseplate');
								utf16ClassicBaseplateHits = countUtf16('Classic Baseplate');
								cookieRamHits = countUtf16('RobloxStudioAuth.ROBLOSECURITY') + countAscii('RobloxStudioAuth.ROBLOSECURITY');
								const qsgMarkerHits = {
									qtQuickBackendSoftware: countAscii('QT_QUICK_BACKEND=software') + countUtf16('QT_QUICK_BACKEND=software'),
									qtOpenGlAngle: countAscii('QT_OPENGL=angle') + countUtf16('QT_OPENGL=angle'),
									qsgDefaultContextStr: countAscii('QSGDefaultContext'),
									qsgSoftwareContextStr: countAscii('QSGSoftwareContext'),
								};
								return { hasBaseplate, hasClassicBaseplate, has1818, has189707, utf16BaseplateHits, utf16ClassicBaseplateHits, cookieRamHits, qsgMarkerHits };
							}
							return { hasBaseplate, hasClassicBaseplate, has1818, has189707, utf16BaseplateHits, utf16ClassicBaseplateHits, cookieRamHits, qsgMarkerHits: null };
					})()`,
					returnByValue: true,
				}, 30000).catch(() => null);
				const tpl = templateCheckRes?.result?.value || {
					hasBaseplate: false,
					hasClassicBaseplate: false,
					has1818: false,
					has189707: false,
					utf16BaseplateHits: 0,
					utf16ClassicBaseplateHits: 0,
					cookieRamHits: 0,
				};
				const cookieOk = snapArg === 'auth' || Boolean(st.savingCookiesLine) || tpl.cookieRamHits > 0;
				if (tpl.utf16BaseplateHits > 0 && tpl.utf16ClassicBaseplateHits > 0 && firstModelPopulatedSec === null) {
					firstModelPopulatedSec = Math.round(elapsed * 10) / 10;
				}
				const idleModelReady =
					(bs.guiEip >>> 0) === 0xf10003e0 &&
					qLen === 0 &&
					tpl.utf16BaseplateHits > 0;
				const eglSwaps = Number(st.egl?.eglSwapBuffersCount || 0);
				const frozenStartPageReady =
					!spinnerFallbackFired &&
					st.hasShowStartPage &&
					showStartPageCount <= 1 &&
					eglSwaps >= 3 &&
					qLen <= 1 &&
					elapsed >= 180 &&
					(spinnerFrozen || (bs.guiEip >>> 0) === 0x2b4c7c0);
				if (
					st.hasTriggerFn &&
					!st.retriggerFired &&
					!st.startPageResume?.inFlight &&
					(idleModelReady || frozenStartPageReady)
				) {
					if (frozenStartPageReady) spinnerFallbackFired = true;
					console.log(
						`[chrome-bake ${elapsed.toFixed(0)}s] invoking triggerStartPageResume(true) (${idleModelReady ? 'idle 0xf10003e0' : 'spinnerFrozen fallback'})`,
					);
					await cdp.send('Runtime.evaluate', {
						expression: `(window.__RBX_STUDIO_RUNTIME__?.triggerStartPageResume || window.__vibeStudioDiag?.triggerStartPageResume)?.(true)`,
						awaitPromise: true,
						returnByValue: true,
					}, 30000).catch((e) => console.log('[chrome-bake] triggerStartPageResume err:', e.message));
				}
				const transitionPostModelOk =
					showStartPageCount > 1 ||
					Boolean(st.retriggerFired) ||
					(firstModelPopulatedSec !== null && lastTransitionSec !== null && lastTransitionSec >= firstModelPopulatedSec);
				const qsgBackendOk = !tpl.qsgMarkerHits || tpl.qsgMarkerHits.qtQuickBackendSoftware === 0;
				const sidebarFinalOk = sidebarPx.nonWhite >= 118000 && sidebarPx.bluePixels >= 40000;
				const sidebarIntermediateOk = sidebarPx.nonWhite >= 30000 && sidebarPx.bluePixels >= 20000;
				const spinnerGoneOk =
					gridPx.spinnerText303030 === 0 &&
					gridPx.spinnerBlue30a0e0 === 0 &&
					gridPx.greyB0b0b0 === 0;
				const templateModelOk =
					fetched150IconsCount > 0 &&
					tpl.utf16BaseplateHits > 0 &&
					tpl.utf16ClassicBaseplateHits > 0 &&
					transitionPostModelOk &&
					qsgBackendOk &&
					sidebarFinalOk &&
					spinnerGoneOk;
				const intermediateGateOk =
					stageArg === 'intermediate' &&
					!spinnerFrozen &&
					spinnerGoneOk &&
					sidebarIntermediateOk &&
					gridPx.distinctColors > 1 &&
					gridPx.solidBlack < 10000 &&
					qsgBackendOk &&
					(tpl.utf16BaseplateHits > 0 || showStartPageCount >= 1) &&
					transitionPostModelOk &&
					cookieOk;
				const qsgBackendMode = qsgBackendOk ? 'angle' : 'software';
				lastGateStats = {
					gateStage: stageArg,
					cardRect: px.rect,
					cardLowerNw: px.nonWhite,
					cardDistinctColors: px.distinctColors,
					cardGridRect: gridPx.rect,
					cardGridNw: gridPx.nonWhite,
					cardGridColors: gridPx.distinctColors,
					cardGridSolidBlack: gridPx.solidBlack,
					sidebarRect: sidebarPx.rect,
					sidebarNw: sidebarPx.nonWhite,
					sidebarBluePixels: sidebarPx.bluePixels,
					sidebarColors: sidebarPx.distinctColors,
					qsgBackendMode,
					qsgMarkerHits: tpl.qsgMarkerHits || null,
					c303030: px.spinnerText303030,
					c30a0e0: px.spinnerBlue30a0e0,
					cb0b0b0: px.greyB0b0b0,
					solidBlack: px.solidBlack,
					fetched150IconsCount,
					utf16BaseplateHits: tpl.utf16BaseplateHits,
					utf16ClassicBaseplateHits: tpl.utf16ClassicBaseplateHits,
					cookieRamHits: tpl.cookieRamHits,
					savingCookiesLine: st.savingCookiesLine,
					startPageLogLine,
					startPageLogSec,
					fbUpdates: st.fbUpdates,
					fbAtStartPage,
					guiEip: '0x' + (bs.guiEip || 0).toString(16),
					spinnerFrozen,
					regionChanged,
				};
				console.log(`[chrome-bake ${elapsed.toFixed(0)}s] stage=${stageArg} screenshot ${pngPath} rect=(${px.rect.x},${px.rect.y},${px.rect.w}x${px.rect.h}) gridRect=(${gridPx.rect.x},${gridPx.rect.y},${gridPx.rect.w}x${gridPx.rect.h}) gridNw=${gridPx.nonWhite} gridColors=${gridPx.distinctColors} gridBlack=${gridPx.solidBlack} sidebarRect=(${sidebarPx.rect.x},${sidebarPx.rect.y},${sidebarPx.rect.w}x${sidebarPx.rect.h}) sidebarNw=${sidebarPx.nonWhite} sidebarBlue=${sidebarPx.bluePixels} hash=${px.regionHash} regionChanged=${regionChanged} lowerNw=${px.nonWhite} #303030=${px.spinnerText303030} #30a0e0=${px.spinnerBlue30a0e0} #b0b0b0=${px.greyB0b0b0} solidBlack=${px.solidBlack} distinctColors=${px.distinctColors} spinnerFrozen=${spinnerFrozen} icons150=${fetched150IconsCount} qsgMode=${qsgBackendMode} cookieOk=${cookieOk} tpl=${JSON.stringify(tpl)} qLen=${qLen} qDeltaFromExit=${qLenAtWaitExit !== null ? qLen - qLenAtWaitExit : 0} fb=${st.fbUpdates} guiEip=0x${(bs.guiEip || 0).toString(16)}`);
				console.log(`[chrome-bake ${elapsed.toFixed(0)}s] top12Colors=${JSON.stringify(px.top12Colors)}`);
				const finalGateOk =
					stageArg === 'final' &&
					px.nonWhite >= 40000 &&
					px.distinctColors >= 40 &&
					gridPx.nonWhite >= 40000 &&
					gridPx.distinctColors >= 40 &&
					spinnerGoneOk &&
					px.solidBlack === 0 &&
					!spinnerFrozen &&
					regionChanged &&
					templateModelOk &&
					cookieOk;
				if (finalGateOk || intermediateGateOk) {
					console.log(`[chrome-bake ${elapsed.toFixed(0)}s] ${stageArg.toUpperCase()} GATE PASS!`);
					baked = true;
					break;
				}
			}
		}

		// Dump Qt/QSG diagnostic lines from guestLogs
		try {
			const qtLogRes = await cdp.send('Runtime.evaluate', {
				expression: `(() => {
					const d = window.__RBX_STUDIO_RUNTIME__;
					return Array.isArray(d?.guestLogs) ? d.guestLogs : [];
				})()`,
				returnByValue: true,
			}, 15000);
			const qtMatches = grepQtGuestLogs(qtLogRes?.result?.value || [], 40);
			console.log(`[chrome-bake] QT_GUEST_LOGS (last ${qtMatches.length} matches):`);
			for (const line of qtMatches) {
				console.log(`  [qt-log] ${line}`);
			}
		} catch (qtLogErr) {
			console.log(`[chrome-bake] QT_GUEST_LOGS_ERR=${qtLogErr.message}`);
		}

		// Dump full guest thread census (TID, startAddr, EIP, wait state) via in-memory HLE1 header
		try {
			const tcRes = await cdp.send('Runtime.evaluate', {
				expression: `(() => {
					const d = window.__RBX_STUDIO_RUNTIME__;
					if (!d || typeof d.exportHleSnapshot !== 'function') return JSON.stringify({ err: 'no exportHleSnapshot' });
					const raw = d.exportHleSnapshot();
					const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
					const hdrLen = dv.getUint32(8, true);
					const hdr = JSON.parse(new TextDecoder().decode(raw.subarray(12, 12 + hdrLen)));
					const threads = (hdr.threads?.threads || []).map((t) => ({
						tid: '0x' + (t.tid >>> 0).toString(16),
						startAddr: '0x' + (t.startAddr >>> 0).toString(16),
						eip: t.savedContext ? '0x' + (t.savedContext.eip >>> 0).toString(16) : null,
						esp: t.savedContext ? '0x' + (t.savedContext.esp >>> 0).toString(16) : null,
						started: !!t.started,
						suspended: !!t.suspended,
						terminated: !!t.terminated,
						lastError: t.lastError >>> 0,
					}));
					return JSON.stringify({
						count: threads.length,
						mainTid: '0x' + ((hdr.threads?.mainTid ?? 0) >>> 0).toString(16),
						currentTid: '0x' + ((hdr.threads?.currentTid ?? 0) >>> 0).toString(16),
						guiEip: '0x' + ((hdr.cpu?.eip ?? 0) >>> 0).toString(16),
						envQsgRenderLoop: (hdr.win32?.env || []).find(([k]) => k === 'QSG_RENDER_LOOP')?.[1] ?? null,
						coopWaitDeadlines: hdr.win32?.coopWaitDeadlines || [],
						threads,
					});
				})()`,
				returnByValue: true,
			}, 60000);
			console.log(`[chrome-bake] THREAD_CENSUS=${tcRes.result?.value || 'null'}`);
		} catch (tcErr) {
			console.log(`[chrome-bake] THREAD_CENSUS_ERR=${tcErr.message}`);
		}

		if (!baked) {
			const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 20000);
			const pngBuf = Buffer.from(shot.data, 'base64');
			const pngPath = outPngArg || path.join(ARTIFACTS_DIR, 'chrome-bake-final.png');
			fs.writeFileSync(pngPath, pngBuf);
			const px = decodePngRegionStats(pngBuf, null);
			lastLowerNw = px.nonWhite;
			console.log(`[chrome-bake] final screenshot ${pngPath} rect=(${px.rect.x},${px.rect.y},${px.rect.w}x${px.rect.h}) lowerNw=${px.nonWhite} distinctColors=${px.distinctColors} spinnerFrozen=${spinnerFrozen}`);
			throw new Error(`Chrome bake gate not met within ${MAX_SEC}s (lowerNw=${lastLowerNw}, distinctColors=${px.distinctColors}, spinnerFrozen=${spinnerFrozen})`);
		}

		if (noExportArg) {
			const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, 20000);
			const pngBuf = Buffer.from(shot.data, 'base64');
			const pngPath = outPngArg || path.join(ARTIFACTS_DIR, 'chrome-bake-noexport.png');
			fs.writeFileSync(pngPath, pngBuf);
			console.log(`[chrome-bake] GATE PASSED (noExport=true, saved ${pngPath})`);
			return;
		}

		// Export HLE1 snapshot from Chrome in 12 MiB base64 slices
		console.log('[chrome-bake] exporting HLE1 snapshot from Chrome...');
		const lenRes = await cdp.send('Runtime.evaluate', {
			expression: `(() => {
				window.__BAKE_BYTES__ = window.__RBX_STUDIO_RUNTIME__.exportHleSnapshot();
				return window.__BAKE_BYTES__.byteLength;
			})()`,
			returnByValue: true,
		}, 60000);
		const rawBytes = lenRes.result.value;
		console.log(`[chrome-bake] exported raw HLE1 bytes=${rawBytes}`);
		const chunks = [];
		let totalGz = 0;
		const SLICE = 4 * 1024 * 1024;
		const fullBuf = Buffer.allocUnsafe(rawBytes);
		for (let off = 0; off < rawBytes; off += SLICE) {
			const end = Math.min(rawBytes, off + SLICE);
			const b64Res = await cdp.send('Runtime.evaluate', {
				expression: `(() => {
					const u = window.__BAKE_BYTES__.subarray(${off}, ${end});
					let s = '';
					for (let i = 0; i < u.length; i += 0x8000) {
						s += String.fromCharCode.apply(null, u.subarray(i, Math.min(u.length, i + 0x8000)));
					}
					return btoa(s);
				})()`,
				returnByValue: true,
			}, 60000);
			if (typeof b64Res?.result?.value !== 'string') {
				throw new Error(`Slice export failed at off=${off}: ${JSON.stringify(b64Res?.exceptionDetails || b64Res)}`);
			}
			Buffer.from(b64Res.result.value, 'base64').copy(fullBuf, off);
		}

		const snapBaseName = stageArg === 'intermediate' ? 'studio-auth-sidebar-only' : 'studio-auth';
		const partRe = new RegExp(`^${snapBaseName}\\.hle1\\.part\\d+\\.gz$`);
		// Clean old part*.gz files for this stage target
		for (const f of fs.readdirSync(OUT_PUBLIC_DIR)) {
			if (partRe.test(f)) fs.unlinkSync(path.join(OUT_PUBLIC_DIR, f));
		}
		let idx = 0;
		for (let off = 0; off < rawBytes; off += RAW_CHUNK_SIZE) {
			const partRaw = fullBuf.subarray(off, Math.min(rawBytes, off + RAW_CHUNK_SIZE));
			const gz = zlib.gzipSync(partRaw, { level: 6 });
			const name = `${snapBaseName}.hle1.part${String(idx).padStart(3, '0')}.gz`;
			fs.writeFileSync(path.join(OUT_PUBLIC_DIR, name), gz);
			chunks.push({
				name,
				byteLength: gz.byteLength,
				rawByteLength: partRaw.byteLength,
				codec: 'gzip',
				sha256: sha256Hex(gz),
			});
			totalGz += gz.byteLength;
			idx++;
		}
		const manifest = {
			format: 'HLE1',
			version: 1,
			appId: 'roblox-studio',
			stage: stageArg === 'intermediate' ? 'authenticated-sidebar-only' : 'authenticated',
			targetState: stageArg === 'intermediate' ? 'start-page-software-sidebar-only' : 'start-page-angle-chrome',
			qsgBackendMode: lastGateStats?.qsgBackendMode ?? (stageArg === 'intermediate' ? 'software-backend-expected' : 'angle'),
			cardGridState: stageArg === 'intermediate' ? 'solid-black-software-backend' : 'rendered-angle-cards',
			cardGridColors: lastGateStats?.cardGridColors ?? null,
			cardGridSolidBlack: lastGateStats?.cardGridSolidBlack ?? null,
			sidebarNonWhite: lastGateStats?.sidebarNw ?? null,
			sidebarBluePixels: lastGateStats?.sidebarBluePixels ?? null,
			fetched150IconsCount: lastGateStats?.fetched150IconsCount ?? 0,
			codec: 'gzip',
			chunkedCodec: 'gzip-per-chunk',
			bakedAt: new Date().toISOString(),
			runtimeBundleSha256: runtimeSha,
			baseUrl,
			qvLowerNw: lastLowerNw,
			instructionCountAtCapture: lastState?.bs?.instructionCount || 0,
			cachedGfxModeAtCapture: lastState?.bs?.cachedGfxMode ?? null,
			guiEipAtCapture: lastState?.bs?.guiEip ?? null,
			totalBytes: totalGz,
			rawBytes,
			chunkSize: RAW_CHUNK_SIZE,
			chunks,
		};
		const manifestPath = path.join(OUT_PUBLIC_DIR, `${snapBaseName}.manifest.json`);
		fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
		console.log(`[chrome-bake] SAVED ${manifestPath} (${chunks.length} chunks, ${totalGz} B gz, ${rawBytes} B raw, sha256=${sha256Hex(fs.readFileSync(manifestPath))})`);
		console.log(`[chrome-bake] wallSec=${((Date.now() - tStart) / 1000).toFixed(1)} loadavg end: ${os.loadavg().map((v) => v.toFixed(2)).join(', ')}`);
	} finally {
		if (cdp) cdp.close();
		if (brave) { try { brave.kill('SIGKILL'); } catch {} }
		if (localMirror) { try { await localMirror.close(); } catch {} }
		try { fs.rmSync(PROFILE_DIR, { recursive: true, force: true }); } catch {}
	}
}

main().catch((e) => {
	console.error('[chrome-bake] FAILED:', e);
	process.exit(1);
});
