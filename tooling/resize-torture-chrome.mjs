#!/usr/bin/env node
// Real headless Chrome resize torture test suite for vibeOS VM windows.
// Serves dist/ with COOP/COEP/CORP headers over local HTTP (raw .vds.br with no Content-Encoding)
// and drives vibeBox presets (default: vibedos-wince200, vibedos-wince3, vibedos-wince500, vibedos-win31)
// through initial dock clearance, right-edge grow, bottom-right shrink, maximize/unmaximize,
// titlebar drag, and post-resize WinCE Start button coordinate accuracy.
//
// Usage:
//   node tooling/resize-torture-chrome.mjs
//     [--presets vibedos-wince200,vibedos-wince3,vibedos-wince500,vibedos-win31]
//     [--dist dist] [--shots-dir DIR] [--size 1280x800] [--port 0] [--cdp-port N]
//     [--boot-timeout 120000] [--chrome PATH] [--json OUT.json]
//
// Do not run npm/npx; invoke directly with node.

import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const DEFAULT_PRESETS = [
	'vibedos-wince200',
	'vibedos-wince3',
	'vibedos-wince500',
	'vibedos-win31',
];

const DEFAULT_SHOTS_DIR = '/home/user/.gemini/antigravity/brain/31414e73-8e73-40d9-b95d-77ce295e71c9/scratch';

const FIXED_RES_PRESETS = new Set([
	'vibedos-wince100',
	'vibedos-wince200',
	'vibedos-wince211',
	'vibedos-wince3',
	'vibedos-wince420',
	'vibedos-wince500',
	'vibedos-wince600',
	'vibedos-wince700',
	'vibedos-wince800',
]);

const EXPECTED_NATIVE_ASPECT = {
	'vibedos-wince100': 480 / 240,
	'vibedos-wince200': 640 / 480,
	'vibedos-wince211': 320 / 200,
	'vibedos-wince3': 800 / 600,
	'vibedos-wince420': 800 / 600,
	'vibedos-wince500': 800 / 600,
	'vibedos-wince600': 800 / 600,
	'vibedos-wince700': 800 / 600,
	'vibedos-wince800': 800 / 600,
	'vibedos-win31': 1024 / 768,
};

const MIME_TYPES = {
	'.html': 'text/html; charset=utf-8',
	'.htm': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.cjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.map': 'application/json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.svg': 'image/svg+xml',
	'.ico': 'image/x-icon',
	'.cur': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.otf': 'font/otf',
	'.xml': 'application/xml; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.md': 'text/plain; charset=utf-8',
	'.mp3': 'audio/mpeg',
	'.ogg': 'audio/ogg',
	'.wav': 'audio/wav',
	'.webm': 'video/webm',
	'.mp4': 'video/mp4',
	// Pre-compressed .vds.br snapshots are decoded in JS (no Content-Encoding header).
	'.br': 'application/octet-stream',
	'.gz': 'application/octet-stream',
	'.img': 'application/octet-stream',
	'.bin': 'application/octet-stream',
	'.vds': 'application/octet-stream',
};

const ISOLATION_HEADERS = {
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Embedder-Policy': 'credentialless',
	'Cross-Origin-Resource-Policy': 'cross-origin',
	'Origin-Agent-Cluster': '?1',
	'Cache-Control': 'no-store',
};

function parseArgs(argv) {
	const option = (name, fallback) => {
		const idx = argv.indexOf(name);
		return idx >= 0 && argv[idx + 1] != null ? argv[idx + 1] : fallback;
	};
	const presetRaw = option('--presets', DEFAULT_PRESETS.join(','));
	const presets = presetRaw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => (s.startsWith('vibedos-') ? s : `vibedos-${s}`));
	const [width, height] = option('--size', '1280x800').split('x').map(Number);
	return {
		presets,
		distDir: path.resolve(repoRoot, option('--dist', 'dist')),
		shotsDir: path.resolve(option('--shots-dir', DEFAULT_SHOTS_DIR)),
		width: Number.isFinite(width) && width > 0 ? Math.round(width) : 1280,
		height: Number.isFinite(height) && height > 0 ? Math.round(height) : 800,
		port: Number(option('--port', '0')),
		cdpPort: option('--cdp-port', null) ? Number(option('--cdp-port', '0')) : null,
		bootTimeoutMs: Number(option('--boot-timeout', '120000')),
		chromeOverride: option('--chrome', null),
		jsonOut: option('--json', null),
	};
}

function findChromeBinary(override) {
	if (override && fs.existsSync(override)) return override;
	if (process.env.VIBEOS_CHROME && fs.existsSync(process.env.VIBEOS_CHROME)) {
		return process.env.VIBEOS_CHROME;
	}
	const pwCache = path.join(os.homedir(), '.cache/ms-playwright');
	if (fs.existsSync(pwCache)) {
		try {
			const dirs = fs
				.readdirSync(pwCache)
				.filter((d) => /^chromium-\d+$/.test(d))
				.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
			for (const d of dirs) {
				const candidate = path.join(pwCache, d, 'chrome-linux64/chrome');
				if (fs.existsSync(candidate)) return candidate;
			}
		} catch {
			// ignore cache scan failure
		}
	}
	for (const candidate of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
		if (fs.existsSync(candidate)) return candidate;
	}
	return null;
}

function findFreePort() {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.on('error', reject);
		srv.listen(0, '127.0.0.1', () => {
			const addr = srv.address();
			const port = typeof addr === 'object' && addr ? addr.port : 0;
			srv.close((err) => (err ? reject(err) : resolve(port)));
		});
	});
}

function startDistServer(distDir, port) {
	if (!fs.existsSync(path.join(distDir, 'index.html'))) {
		throw new Error(`dist/index.html not found at ${distDir}`);
	}
	const rootPrefix = distDir.endsWith(path.sep) ? distDir : distDir + path.sep;
	const server = http.createServer((req, res) => {
		try {
			const rawUrl = req.url || '/';
			const reqPath = decodeURIComponent(rawUrl.split('?')[0].split('#')[0]);
			let candidate = path.resolve(distDir, '.' + (reqPath.startsWith('/') ? reqPath : '/' + reqPath));
			if (candidate !== distDir && !candidate.startsWith(rootPrefix)) {
				res.writeHead(403, ISOLATION_HEADERS);
				res.end('Forbidden');
				return;
			}
			let stat = null;
			try {
				stat = fs.statSync(candidate);
				if (stat.isDirectory()) {
					const idx = path.join(candidate, 'index.html');
					if (fs.existsSync(idx)) {
						candidate = idx;
						stat = fs.statSync(candidate);
					} else {
						stat = null;
					}
				}
			} catch {
				stat = null;
			}
			if (!stat) {
				// SPA fallback only for extensionless routes.
				if (!path.extname(reqPath)) {
					candidate = path.join(distDir, 'index.html');
					stat = fs.statSync(candidate);
				} else {
					res.writeHead(404, ISOLATION_HEADERS);
					res.end('Not found');
					return;
				}
			}
			const ext = path.extname(candidate).toLowerCase();
			const contentType = MIME_TYPES[ext] || 'application/octet-stream';
			const baseHeaders = {
				...ISOLATION_HEADERS,
				'Content-Type': contentType,
				'Accept-Ranges': 'bytes',
			};
			if (req.method === 'HEAD') {
				res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
				res.end();
				return;
			}
			const range = req.headers.range;
			if (range && typeof range === 'string') {
				const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
				if (match) {
					const start = match[1] ? Number(match[1]) : 0;
					const end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
					if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < stat.size) {
						res.writeHead(206, {
							...baseHeaders,
							'Content-Range': `bytes ${start}-${end}/${stat.size}`,
							'Content-Length': end - start + 1,
						});
						fs.createReadStream(candidate, { start, end }).pipe(res);
						return;
					}
					res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` });
					res.end();
					return;
				}
			}
			res.writeHead(200, { ...baseHeaders, 'Content-Length': stat.size });
			fs.createReadStream(candidate).pipe(res);
		} catch (err) {
			res.writeHead(500, ISOLATION_HEADERS);
			res.end(String(err));
		}
	});
	return new Promise((resolve, reject) => {
		server.on('error', reject);
		server.listen(port, '127.0.0.1', () => {
			const addr = server.address();
			const actualPort = typeof addr === 'object' && addr ? addr.port : port;
			resolve({
				url: `http://127.0.0.1:${actualPort}/`,
				port: actualPort,
				close: () => new Promise((done) => server.close(() => done())),
			});
		});
	});
}

function round(n, digits = 2) {
	if (!Number.isFinite(n)) return null;
	const p = 10 ** digits;
	return Math.round(n * p) / p;
}

function computePaintedCanvasRect(canvasRect, nativeW, nativeH, objectFit) {
	const left = canvasRect.left;
	const top = canvasRect.top;
	const width = canvasRect.width;
	const height = canvasRect.height;
	if (!nativeW || !nativeH || !width || !height || objectFit === 'fill') {
		return { left, top, width, height, right: left + width, bottom: top + height };
	}
	const srcRatio = nativeW / nativeH;
	const boxRatio = width / height;
	let w = width;
	let h = height;
	if (objectFit === 'contain' || objectFit === 'scale-down') {
		if (boxRatio > srcRatio) {
			w = height * srcRatio;
		} else {
			h = width / srcRatio;
		}
	}
	const ox = left + (width - w) / 2;
	const oy = top + (height - h) / 2;
	return { left: ox, top: oy, width: w, height: h, right: ox + w, bottom: oy + h };
}

function analyzeRegion(png, rect) {
	const x0 = Math.max(0, Math.floor(rect.left));
	const y0 = Math.max(0, Math.floor(rect.top));
	const x1 = Math.min(png.width, Math.ceil(rect.left + rect.width));
	const y1 = Math.min(png.height, Math.ceil(rect.top + rect.height));
	if (x1 <= x0 || y1 <= y0) {
		return { pixels: 0, litShare: 0, meanLuma: 0, stdLuma: 0 };
	}
	const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 40000)));
	let count = 0;
	let lit = 0;
	let sum = 0;
	let sumSq = 0;
	for (let y = y0; y < y1; y += step) {
		const rowOff = y * png.width;
		for (let x = x0; x < x1; x += step) {
			const i = (rowOff + x) * 4;
			const r = png.data[i];
			const g = png.data[i + 1];
			const b = png.data[i + 2];
			if (r + g + b > 24) lit++;
			const luma = 0.299 * r + 0.587 * g + 0.114 * b;
			sum += luma;
			sumSq += luma * luma;
			count++;
		}
	}
	const mean = count ? sum / count : 0;
	const variance = count ? Math.max(0, sumSq / count - mean * mean) : 0;
	return {
		pixels: count,
		litShare: count ? round(lit / count, 4) : 0,
		meanLuma: round(mean, 2),
		stdLuma: round(Math.sqrt(variance), 2),
	};
}

function diffRegion(pngA, pngB, rect, threshold = 24) {
	const maxW = Math.min(pngA.width, pngB.width);
	const maxH = Math.min(pngA.height, pngB.height);
	const x0 = Math.max(0, Math.floor(rect.left));
	const y0 = Math.max(0, Math.floor(rect.top));
	const x1 = Math.min(maxW, Math.ceil(rect.left + rect.width));
	const y1 = Math.min(maxH, Math.ceil(rect.top + rect.height));
	if (x1 <= x0 || y1 <= y0) {
		return { totalPixels: 0, changedPixels: 0, changedShare: 0 };
	}
	let total = 0;
	let changed = 0;
	for (let y = y0; y < y1; y++) {
		const rowOff = y * pngA.width;
		const rowOffB = y * pngB.width;
		for (let x = x0; x < x1; x++) {
			const iA = (rowOff + x) * 4;
			const iB = (rowOffB + x) * 4;
			const diff =
				Math.abs(pngA.data[iA] - pngB.data[iB]) +
				Math.abs(pngA.data[iA + 1] - pngB.data[iB + 1]) +
				Math.abs(pngA.data[iA + 2] - pngB.data[iB + 2]);
			if (diff > threshold) changed++;
			total++;
		}
	}
	return {
		totalPixels: total,
		changedPixels: changed,
		changedShare: total ? round(changed / total, 4) : 0,
	};
}

async function waitRafs(page, count = 2) {
	await page.eval(
		`new Promise(resolve => { let n = ${count}; const tick = () => { if (--n <= 0) resolve(true); else requestAnimationFrame(tick); }; requestAnimationFrame(tick); })`
	);
}

async function smoothDrag(page, startX, startY, endX, endY, steps = 12, pauseFn) {
	await page.mouse('mouseMoved', startX, startY, 'none', 0);
	await pauseFn(40);
	await page.mouse('mousePressed', startX, startY, 'left', 1);
	await pauseFn(40);
	for (let i = 1; i <= steps; i++) {
		const t = i / steps;
		const x = startX + (endX - startX) * t;
		const y = startY + (endY - startY) * t;
		await page.mouse('mouseMoved', x, y, 'left', 1);
		await pauseFn(25);
	}
	await page.mouse('mouseReleased', endX, endY, 'left', 1);
}

const READ_STATE_EXPR = `(() => {
	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const rectObj = (el) => {
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
	};
	const isVisible = (el) => {
		if (!el || !el.getClientRects().length) return false;
		const cs = getComputedStyle(el);
		if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
		const r = el.getBoundingClientRect();
		return r.width > 0 && r.height > 0;
	};
	const dockSelector = '.docklike-bar, .vo-panel-bottom, .vo-panel[data-edge="bottom"], .task-buttons, [data-wm-kind="dock"] > *';
	const dockCandidates = [...document.querySelectorAll(dockSelector)]
		.filter(isVisible)
		.map((el) => ({ el, rect: rectObj(el) }))
		.filter((c) => c.rect.top > vh * 0.5 && c.rect.height >= 16 && c.rect.height <= vh * 0.2);
	dockCandidates.sort((a, b) => a.rect.top - b.rect.top);
	const dock = dockCandidates[0] ? {
		selector: dockCandidates[0].el.className || dockCandidates[0].el.getAttribute('data-wm-kind') || 'dock',
		rect: dockCandidates[0].rect,
	} : null;

	const vmWindows = [...document.querySelectorAll('.vo-window[data-app-id="vibebox-runtime"]')]
		.filter((w) => !w.hidden && !w.classList.contains('vo-window-closing'));
	const win = vmWindows.at(-1) || null;
	if (!win) {
		return { viewport: { width: vw, height: vh }, dock, win: null };
	}
	let canvas = win.querySelector('canvas.vibebox-canvas') || win.querySelector('.vibebox-screen canvas');
	let frameOffset = null;
	let canvasView = window;
	if (!canvas) {
		const frame = win.querySelector('iframe.vibebox-runner-frame');
		try {
			const inner = frame?.contentDocument?.querySelector('canvas') || null;
			if (inner) {
				canvas = inner;
				canvasView = frame.contentWindow;
				const fr = frame.getBoundingClientRect();
				frameOffset = { left: fr.left, top: fr.top };
			}
		} catch (e) { canvas = null; }
	}
	const screen = win.querySelector('.vibebox-screen');
	const rightHandle = win.querySelector('.vo-resize-right');
	const brHandle = win.querySelector('.vo-resize-bottom-right');
	const maxBtn = win.querySelector('.vo-window-maximize');
	const titlebar = win.querySelector('.vo-titlebar');
	const titleText = win.querySelector('.vo-window-title');
	const root = document.getElementById('vibeos-root');
	const rootStyle = root ? getComputedStyle(root) : null;
	const parsePx = (v) => { const n = parseFloat(v || '0'); return Number.isFinite(n) ? n : 0; };
	const workareaInsets = rootStyle ? {
		top: parsePx(rootStyle.getPropertyValue('--vo-workarea-top')),
		right: parsePx(rootStyle.getPropertyValue('--vo-workarea-right')),
		bottom: parsePx(rootStyle.getPropertyValue('--vo-workarea-bottom')),
		left: parsePx(rootStyle.getPropertyValue('--vo-workarea-left')),
	} : { top: 0, right: 0, bottom: 0, left: 0 };
	const canvasCs = canvas ? canvasView.getComputedStyle(canvas) : null;
	return {
		viewport: { width: vw, height: vh },
		workareaInsets,
		dock,
		nativeShell: root?.dataset.nativeShell || null,
		win: {
			windowId: win.dataset.windowId || null,
			title: titleText?.textContent?.trim() || '',
			maximized: win.classList.contains('vo-maximized'),
			fullscreen: win.classList.contains('vo-xfwm-fullscreen'),
			rect: rectObj(win),
			screenRect: rectObj(screen),
			canvas: canvas ? {
				width: canvas.width,
				height: canvas.height,
				objectFit: canvasCs?.objectFit || 'contain',
				rect: (() => {
					const r = rectObj(canvas);
					if (!r || !frameOffset) return r;
					return {
						left: r.left + frameOffset.left, top: r.top + frameOffset.top,
						right: r.right + frameOffset.left, bottom: r.bottom + frameOffset.top,
						width: r.width, height: r.height,
					};
				})(),
				iframe: Boolean(frameOffset),
			} : null,
			rightHandleRect: rectObj(rightHandle),
			brHandleRect: rectObj(brHandle),
			maxBtnRect: rectObj(maxBtn),
			titlebarRect: rectObj(titlebar),
			titleTextRect: rectObj(titleText),
		},
	};
})()`;

async function openVibeBoxManager(page, pauseFn) {
	// Wait briefly if native shell is still booting into takeover mode.
	const shellEnd = Date.now() + 45000;
	while (Date.now() < shellEnd) {
		const shell = await page.eval(`document.querySelector('#vibeos-root')?.dataset.nativeShell ?? null`);
		if (shell === 'native' || shell === 'legacy') break;
		await pauseFn(250);
	}

	// Dismiss welcome dialog if open.
	await page.eval(`document.querySelector('.vo-welcome .vo-welcome-button.vo-welcome-primary')?.click()`);
	await pauseFn(300);

	// Check if vibeBox manager is already open.
	const alreadyOpen = await page.eval(`Boolean(document.querySelector('.vibebox-vm-row'))`);
	if (alreadyOpen) return true;

	// Method 1: click dock/panel launcher with data-app-id="emulator".
	const clickedLegacyDock = await page.eval(`(() => {
		const btn = document.querySelector('[data-app-id="emulator"]');
		if (btn && btn.getClientRects().length) { btn.click(); return true; }
		return false;
	})()`);
	if (clickedLegacyDock) {
		try {
			await page.waitFor(`Boolean(document.querySelector('.vibebox-vm-row'))`, 'vibeBox manager', 10000);
			return true;
		} catch {
			// continue to fallback launchers
		}
	}

	// Method 2: click native dock launcher matching vibeBox.
	const nativeDockPoint = await page.eval(`(() => {
		const nodes = [...document.querySelectorAll('[data-wm-kind="dock"] button, [data-wm-kind="dock"] [role="button"], .docklike-bar button, .vo-panel-bottom button')];
		for (const el of nodes) {
			if (!el.getClientRects().length) continue;
			const label = [el.getAttribute('title'), el.getAttribute('aria-label'), el.textContent].filter(Boolean).join(' ');
			if (/vibebox/i.test(label)) {
				const r = el.getBoundingClientRect();
				if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
			}
		}
		return null;
	})()`);
	if (nativeDockPoint) {
		await page.click(nativeDockPoint.x, nativeDockPoint.y);
		try {
			await page.waitFor(`Boolean(document.querySelector('.vibebox-vm-row'))`, 'vibeBox manager', 10000);
			return true;
		} catch {
			// continue to Applications menu fallback
		}
	}

	// Method 3: Applications menu -> System -> vibeBox.
	const openedViaMenu = await page.eval(`(() => {
		const appBtn = document.querySelector('.vo-applications');
		if (!appBtn) return false;
		const menu = document.querySelector('.vo-application-menu');
		if (!menu || menu.hidden) appBtn.click();
		for (const label of ['System', 'vibeBox']) {
			const entry = [...document.querySelectorAll('.vo-application-menu .vo-menu-entry')]
				.find(node => node.querySelector(':scope > .vo-menu-item > span:not(.vo-menu-arrow)')?.textContent.trim() === label);
			if (!entry) return false;
			entry.querySelector(':scope > .vo-menu-item').click();
		}
		return true;
	})()`);
	if (openedViaMenu) {
		await page.waitFor(`Boolean(document.querySelector('.vibebox-vm-row'))`, 'vibeBox manager', 15000);
		return true;
	}

	// Method 4: Desktop icon / spotlight fallback for native panel.
	const desktopIcon = await page.eval(`(() => {
		const nodes = [...document.querySelectorAll('button, [role="button"], .vo-desktop-icon, .vgtk-xfdesktop-icon')];
		for (const el of nodes) {
			if (!el.getClientRects().length) continue;
			const label = [el.getAttribute('title'), el.getAttribute('aria-label'), el.textContent].filter(Boolean).join(' ');
			if (/^\\s*vibebox\\s*$/i.test(label.trim())) {
				const r = el.getBoundingClientRect();
				return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
			}
		}
		return null;
	})()`);
	if (desktopIcon) {
		await page.mouse('mouseMoved', desktopIcon.x, desktopIcon.y, 'none', 0);
		await page.mouse('mousePressed', desktopIcon.x, desktopIcon.y, 'left', 1);
		await page.mouse('mouseReleased', desktopIcon.x, desktopIcon.y, 'left', 1);
		await page.mouse('mousePressed', desktopIcon.x, desktopIcon.y, 'left', 2);
		await page.mouse('mouseReleased', desktopIcon.x, desktopIcon.y, 'left', 2);
		await page.waitFor(`Boolean(document.querySelector('.vibebox-vm-row'))`, 'vibeBox manager', 15000);
		return true;
	}

	throw new Error('Could not open vibeBox Manager via dock, Applications menu, or desktop icon');
}

async function launchVmPreset(page, preset, pauseFn) {
	// Ensure the preset row is visible (expand collapsed group headers if needed).
	const rowExpr = `Boolean(document.querySelector('.vibebox-vm-row[data-vm-id=${JSON.stringify(preset)}]'))`;
	let hasRow = await page.eval(rowExpr);
	for (let i = 0; i < 20 && !hasRow; i++) {
		await pauseFn(250);
		hasRow = await page.eval(rowExpr);
	}
	if (!hasRow) {
		await page.eval(`(() => {
			for (const hdr of document.querySelectorAll('.vibebox-vm-group-header, .vibebox-group-header')) {
				hdr.click();
			}
		})()`);
		await pauseFn(250);
		hasRow = await page.eval(`Boolean(document.querySelector('.vibebox-vm-row[data-vm-id=${JSON.stringify(preset)}]'))`);
	}
	if (!hasRow) {
		const opened = await page.eval(`(() => {
			const api = window.vibeosApps;
			if (api && typeof api.open === 'function') { api.open('emulator', [${JSON.stringify(preset)}]); return true; }
			return false;
		})()`);
		if (opened) return 'apps-open';
	}
	if (!hasRow) {
		const available = await page.eval(`[...document.querySelectorAll('.vibebox-vm-row')].map(el => el.dataset.vmId)`);
		throw new Error(`Preset row not found for ${preset}. Available: ${JSON.stringify(available)}`);
	}
	await page.eval(`(() => {
		const row = document.querySelector('.vibebox-vm-row[data-vm-id=${JSON.stringify(preset)}]');
		row.scrollIntoView({ block: 'center' });
		row.click();
	})()`);
	await pauseFn(250);
	const started = await page.eval(`(() => {
		const btn = document.querySelector('.vibebox-split-main');
		if (btn && !btn.disabled) { btn.click(); return 'toolbar-start'; }
		const row = document.querySelector('.vibebox-vm-row[data-vm-id=${JSON.stringify(preset)}]');
		if (row) {
			row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
			return 'row-dblclick';
		}
		return null;
	})()`);
	if (!started) throw new Error(`Failed to trigger Start for ${preset}`);
	return started;
}

function makeRecord(pass, details) {
	return { pass: Boolean(pass), ...details };
}

async function runPreset(endpoint, baseUrl, preset, opts, helpers) {
	const { openPage, decodePng, pause } = helpers;
	const shotPath = (step) => path.join(opts.shotsDir, `w23-torture-${preset}-${step}.png`);
	const page = await openPage(endpoint, { width: opts.width, height: opts.height });
	const consoleErrors = [];
	const runtimeExceptions = [];
	const origSend = page.send;

	const snapshotErrors = () => ({
		exceptions: page.errors.length,
		consoleErrors: page.console.filter((line) => line.startsWith('error:')).length,
	});
	const diffErrors = (before) => ({
		exceptions: page.errors.slice(before.exceptions),
		consoleErrors: page.console.filter((line) => line.startsWith('error:')).slice(before.consoleErrors),
	});

	const report = {
		preset,
		passed: false,
		assertions: {},
		screenshots: {},
		consoleErrors: [],
		runtimeExceptions: [],
		error: null,
	};

	const assertCheck = (name, pass, details = {}) => {
		report.assertions[name] = makeRecord(pass, details);
		return pass;
	};

	try {
		await origSend('Page.enable');
		await page.goto(baseUrl);
		await page.waitFor(`document.querySelector('#vibeos-root')?.dataset.booted === 'true'`, 'desktop boot', 60000);
		const isolated = await page.eval(`Boolean(self.crossOriginIsolated)`);
		assertCheck('cross_origin_isolated', isolated, { crossOriginIsolated: isolated });
		if (!isolated) throw new Error('Page is not crossOriginIsolated (COOP/COEP headers missing?)');

		await openVibeBoxManager(page, pause);
		await launchVmPreset(page, preset, pause);

		// Step 1: Wait for boot / guest canvas visible (>= 300px wide) and non-black.
		const bootDeadline = Date.now() + opts.bootTimeoutMs;
		let initialState = null;
		let initialPngBuf = null;
		let initialPng = null;
		let initialLit = null;
		while (Date.now() < bootDeadline) {
			const state = await page.eval(READ_STATE_EXPR);
			const canvas = state?.win?.canvas;
			if (canvas && canvas.rect.width >= 300 && canvas.rect.height >= 200) {
				const buf = await page.screenshot();
				const png = decodePng(buf);
				const painted = computePaintedCanvasRect(canvas.rect, canvas.width, canvas.height, canvas.objectFit);
				const stats = analyzeRegion(png, painted);
				initialState = state;
				initialPngBuf = buf;
				initialPng = png;
				initialLit = stats;
				if (stats.litShare >= 0.05) break;
			}
			await pause(600);
		}
		if (!initialState?.win?.canvas) {
			throw new Error(`Timed out waiting for ${preset} VM window with canvas >= 300px wide`);
		}
		// Let initial paint settle slightly.
		await pause(800);
		await waitRafs(page, 2);
		initialState = await page.eval(READ_STATE_EXPR);
		initialPngBuf = await page.screenshot(shotPath('initial'));
		initialPng = decodePng(initialPngBuf);
		report.screenshots.initial = shotPath('initial');

		const initCanvas = initialState.win.canvas;
		const initPainted = computePaintedCanvasRect(initCanvas.rect, initCanvas.width, initCanvas.height, initCanvas.objectFit);
		initialLit = analyzeRegion(initialPng, initPainted);
		const isFixedRes = FIXED_RES_PRESETS.has(preset);
		const expectedAspect =
			EXPECTED_NATIVE_ASPECT[preset] ??
			(initCanvas.width && initCanvas.height ? initCanvas.width / initCanvas.height : initCanvas.rect.width / initCanvas.rect.height);

		assertCheck('boot_canvas_visible', initCanvas.rect.width >= 300 && initCanvas.rect.height >= 200, {
			canvasCss: { width: round(initCanvas.rect.width), height: round(initCanvas.rect.height) },
			canvasNative: { width: initCanvas.width, height: initCanvas.height },
			objectFit: initCanvas.objectFit,
			windowRect: initialState.win.rect,
			initiallyMaximized: initialState.win.maximized,
		});
		assertCheck('boot_canvas_non_black', initialLit.litShare >= 0.05, initialLit);

		// Step 2: Initial window does NOT overlap bottom dock (winRect.bottom <= dockTop + 2).
		const initDockTop = initialState.dock?.rect?.top ?? initialState.viewport.height;
		assertCheck('initial_no_dock_overlap', initialState.win.rect.bottom <= initDockTop + 2, {
			winBottom: round(initialState.win.rect.bottom),
			dockTop: round(initDockTop),
			dockFound: Boolean(initialState.dock),
			dockSelector: initialState.dock?.selector ?? null,
			clearancePx: round(initDockTop - initialState.win.rect.bottom),
		});

		// Ensure window is focused and not maximized before edge resize drags.
		if (initialState.win.maximized && initialState.win.maxBtnRect) {
			await page.click(
				initialState.win.maxBtnRect.left + initialState.win.maxBtnRect.width / 2,
				initialState.win.maxBtnRect.top + initialState.win.maxBtnRect.height / 2
			);
			await pause(600);
			await waitRafs(page, 2);
		}

		// Step 3: Drag the right resize edge outward by +160px (or up to viewport right edge).
		const beforeGrow = await page.eval(READ_STATE_EXPR);
		if (!beforeGrow.win.rightHandleRect) {
			throw new Error(`Missing .vo-resize-right handle on ${preset} VM window`);
		}
		const rHandle = beforeGrow.win.rightHandleRect;
		const growStartX = Math.max(0, Math.min(beforeGrow.viewport.width - 1, rHandle.left + rHandle.width / 2));
		const growStartY = Math.max(
			0,
			Math.min(beforeGrow.viewport.height - 1, rHandle.top + rHandle.height / 2)
		);
		const growTargetX = Math.min(beforeGrow.viewport.width - 2, growStartX + 160);
		const growAttemptedDx = growTargetX - growStartX;
		await smoothDrag(page, growStartX, growStartY, growTargetX, growStartY, 12, pause);
		await pause(700);
		await waitRafs(page, 2);

		const afterGrow = await page.eval(READ_STATE_EXPR);
		const growPngBuf = await page.screenshot(shotPath('right-grow'));
		const growPng = decodePng(growPngBuf);
		report.screenshots.rightGrow = shotPath('right-grow');

		const growDeltaW = afterGrow.win.rect.width - beforeGrow.win.rect.width;
		const growDeltaH = afterGrow.win.rect.height - beforeGrow.win.rect.height;
		const growMinExpected = growAttemptedDx >= 40 ? Math.min(40, growAttemptedDx * 0.25) : 1;
		const growCanvas = afterGrow.win.canvas;
		const growPainted = computePaintedCanvasRect(growCanvas.rect, growCanvas.width, growCanvas.height, growCanvas.objectFit);
		const growLit = analyzeRegion(growPng, growPainted);
		const growAspect = growPainted.height > 0 ? growPainted.width / growPainted.height : 0;
		const growAspectErr = Math.abs(growAspect - expectedAspect);
		const growDockTop = afterGrow.dock?.rect?.top ?? afterGrow.viewport.height;

		assertCheck('right_grow_expanded', growAttemptedDx < 4 ? true : growDeltaW >= growMinExpected, {
			beforeWidth: round(beforeGrow.win.rect.width),
			afterWidth: round(afterGrow.win.rect.width),
			deltaW: round(growDeltaW),
			deltaH: round(growDeltaH),
			attemptedDx: round(growAttemptedDx),
			minExpectedDeltaW: round(growMinExpected),
			snappedBack: growAttemptedDx >= 40 && growDeltaW < growMinExpected,
		});
		assertCheck('right_grow_aspect_ratio', isFixedRes ? growAspectErr <= 0.05 : growAspect > 0.5 && growAspect < 3.5, {
			isFixedRes,
			expectedAspect: round(expectedAspect, 4),
			actualAspect: round(growAspect, 4),
			aspectError: round(growAspectErr, 4),
			paintedRect: {
				left: round(growPainted.left),
				top: round(growPainted.top),
				width: round(growPainted.width),
				height: round(growPainted.height),
			},
			canvasNative: { width: growCanvas.width, height: growCanvas.height },
		});
		assertCheck('right_grow_non_black', growLit.litShare >= 0.05, growLit);
		assertCheck('right_grow_above_dock', afterGrow.win.rect.bottom <= growDockTop + 2, {
			winBottom: round(afterGrow.win.rect.bottom),
			dockTop: round(growDockTop),
			clearancePx: round(growDockTop - afterGrow.win.rect.bottom),
		});

		// Step 4: Drag the bottom-right corner inward by (-140, -100).
		const errorsBeforeShrink = snapshotErrors();
		const beforeShrink = await page.eval(READ_STATE_EXPR);
		if (!beforeShrink.win.brHandleRect) {
			throw new Error(`Missing .vo-resize-bottom-right handle on ${preset} VM window`);
		}
		const brHandle = beforeShrink.win.brHandleRect;
		const brStartX = Math.max(0, Math.min(beforeShrink.viewport.width - 1, brHandle.left + brHandle.width / 2));
		const brStartY = Math.max(0, Math.min(beforeShrink.viewport.height - 1, brHandle.top + brHandle.height / 2));
		const brTargetX = Math.max(40, brStartX - 140);
		const brTargetY = Math.max(40, brStartY - 100);
		await smoothDrag(page, brStartX, brStartY, brTargetX, brTargetY, 12, pause);
		await pause(700);
		await waitRafs(page, 2);

		const afterShrink = await page.eval(READ_STATE_EXPR);
		const shrinkErrors = diffErrors(errorsBeforeShrink);
		const shrinkPngBuf = await page.screenshot(shotPath('corner-shrink'));
		const shrinkPng = decodePng(shrinkPngBuf);
		report.screenshots.cornerShrink = shotPath('corner-shrink');

		const shrinkDeltaW = afterShrink.win.rect.width - beforeShrink.win.rect.width;
		const shrinkDeltaH = afterShrink.win.rect.height - beforeShrink.win.rect.height;
		const shrinkCanvas = afterShrink.win.canvas;
		const shrinkPainted = computePaintedCanvasRect(
			shrinkCanvas.rect,
			shrinkCanvas.width,
			shrinkCanvas.height,
			shrinkCanvas.objectFit
		);
		const shrinkLit = analyzeRegion(shrinkPng, shrinkPainted);
		const shrinkDockTop = afterShrink.dock?.rect?.top ?? afterShrink.viewport.height;

		assertCheck('corner_shrink_size', shrinkDeltaW <= -20 || shrinkDeltaH <= -20, {
			before: { width: round(beforeShrink.win.rect.width), height: round(beforeShrink.win.rect.height) },
			after: { width: round(afterShrink.win.rect.width), height: round(afterShrink.win.rect.height) },
			deltaW: round(shrinkDeltaW),
			deltaH: round(shrinkDeltaH),
		});
		assertCheck('corner_shrink_non_black', shrinkLit.litShare >= 0.05, shrinkLit);
		assertCheck('corner_shrink_above_dock', afterShrink.win.rect.bottom <= shrinkDockTop + 2, {
			winBottom: round(afterShrink.win.rect.bottom),
			dockTop: round(shrinkDockTop),
			clearancePx: round(shrinkDockTop - afterShrink.win.rect.bottom),
		});
		assertCheck(
			'corner_shrink_zero_errors',
			shrinkErrors.exceptions.length === 0 && shrinkErrors.consoleErrors.length === 0,
			shrinkErrors
		);

		// Step 5: Click Maximize then Unmaximize.
		const preMax = await page.eval(READ_STATE_EXPR);
		if (!preMax.win.maxBtnRect) {
			throw new Error(`Missing .vo-window-maximize button on ${preset} VM window`);
		}
		await page.click(
			preMax.win.maxBtnRect.left + preMax.win.maxBtnRect.width / 2,
			preMax.win.maxBtnRect.top + preMax.win.maxBtnRect.height / 2
		);
		await pause(750);
		await waitRafs(page, 2);

		const maxState = await page.eval(READ_STATE_EXPR);
		const maxPngBuf = await page.screenshot(shotPath('maximize'));
		const maxPng = decodePng(maxPngBuf);
		report.screenshots.maximize = shotPath('maximize');

		const maxCanvas = maxState.win.canvas;
		const maxPainted = computePaintedCanvasRect(maxCanvas.rect, maxCanvas.width, maxCanvas.height, maxCanvas.objectFit);
		const maxLit = analyzeRegion(maxPng, maxPainted);
		const maxDockTop = maxState.dock?.rect?.top ?? maxState.viewport.height;
		const expectedWorkW =
			maxState.viewport.width - maxState.workareaInsets.left - maxState.workareaInsets.right;
		const expectedWorkH =
			Math.min(maxDockTop, maxState.viewport.height - maxState.workareaInsets.bottom) -
			maxState.workareaInsets.top;

		assertCheck(
			'maximize_expanded',
			maxState.win.maximized &&
				maxState.win.rect.width >= expectedWorkW - 24 &&
				maxState.win.rect.height >= expectedWorkH - 24,
			{
				maximizedClass: maxState.win.maximized,
				windowRect: maxState.win.rect,
				expectedWorkarea: { width: round(expectedWorkW), height: round(expectedWorkH) },
				preMaxSize: { width: round(preMax.win.rect.width), height: round(preMax.win.rect.height) },
			}
		);
		assertCheck('maximize_above_dock', maxState.win.rect.bottom <= maxDockTop + 2, {
			winBottom: round(maxState.win.rect.bottom),
			dockTop: round(maxDockTop),
			clearancePx: round(maxDockTop - maxState.win.rect.bottom),
		});
		assertCheck('maximize_non_black', maxLit.litShare >= 0.05, maxLit);

		await page.click(
			maxState.win.maxBtnRect.left + maxState.win.maxBtnRect.width / 2,
			maxState.win.maxBtnRect.top + maxState.win.maxBtnRect.height / 2
		);
		await pause(750);
		await waitRafs(page, 2);

		const unmaxState = await page.eval(READ_STATE_EXPR);
		const unmaxPngBuf = await page.screenshot(shotPath('unmaximize'));
		const unmaxPng = decodePng(unmaxPngBuf);
		report.screenshots.unmaximize = shotPath('unmaximize');

		const unmaxCanvas = unmaxState.win.canvas;
		const unmaxPainted = computePaintedCanvasRect(
			unmaxCanvas.rect,
			unmaxCanvas.width,
			unmaxCanvas.height,
			unmaxCanvas.objectFit
		);
		const unmaxLit = analyzeRegion(unmaxPng, unmaxPainted);
		const unmaxDockTop = unmaxState.dock?.rect?.top ?? unmaxState.viewport.height;
		const restoreDeltaW = Math.abs(unmaxState.win.rect.width - preMax.win.rect.width);
		const restoreDeltaH = Math.abs(unmaxState.win.rect.height - preMax.win.rect.height);

		assertCheck(
			'unmaximize_restored',
			!unmaxState.win.maximized && restoreDeltaW <= 20 && restoreDeltaH <= 20,
			{
				maximizedClass: unmaxState.win.maximized,
				preMax: { width: round(preMax.win.rect.width), height: round(preMax.win.rect.height) },
				afterUnmax: { width: round(unmaxState.win.rect.width), height: round(unmaxState.win.rect.height) },
				restoreDeltaW: round(restoreDeltaW),
				restoreDeltaH: round(restoreDeltaH),
			}
		);
		assertCheck('unmaximize_above_dock', unmaxState.win.rect.bottom <= unmaxDockTop + 2, {
			winBottom: round(unmaxState.win.rect.bottom),
			dockTop: round(unmaxDockTop),
			clearancePx: round(unmaxDockTop - unmaxState.win.rect.bottom),
		});
		assertCheck('unmaximize_non_black', unmaxLit.litShare >= 0.05, unmaxLit);

		// Step 6: Drag titlebar by (+40, +20) and assert size stays unchanged (<= 2px tolerance).
		const preMove = await page.eval(READ_STATE_EXPR);
		const tb = preMove.win.titleTextRect || preMove.win.titlebarRect;
		if (!tb) {
			throw new Error(`Missing .vo-titlebar on ${preset} VM window`);
		}
		const moveStartX = tb.left + Math.min(80, Math.max(12, tb.width * 0.4));
		const moveStartY = tb.top + tb.height / 2;
		const moveEndX = Math.min(preMove.viewport.width - 10, moveStartX + 40);
		const moveEndY = Math.min(preMove.viewport.height - 10, moveStartY + 20);
		await smoothDrag(page, moveStartX, moveStartY, moveEndX, moveEndY, 10, pause);
		await pause(550);
		await waitRafs(page, 2);

		const afterMove = await page.eval(READ_STATE_EXPR);
		await page.screenshot(shotPath('titlebar-move'));
		report.screenshots.titlebarMove = shotPath('titlebar-move');

		const moveDx = afterMove.win.rect.left - preMove.win.rect.left;
		const moveDy = afterMove.win.rect.top - preMove.win.rect.top;
		const moveSizeDiffW = Math.abs(afterMove.win.rect.width - preMove.win.rect.width);
		const moveSizeDiffH = Math.abs(afterMove.win.rect.height - preMove.win.rect.height);
		const moveDockTop = afterMove.dock?.rect?.top ?? afterMove.viewport.height;

		assertCheck('titlebar_move_shifted', Math.abs(moveDx) >= 5 || Math.abs(moveDy) >= 5, {
			dx: round(moveDx),
			dy: round(moveDy),
			before: { left: round(preMove.win.rect.left), top: round(preMove.win.rect.top) },
			after: { left: round(afterMove.win.rect.left), top: round(afterMove.win.rect.top) },
		});
		assertCheck('titlebar_move_size_unchanged', moveSizeDiffW <= 2 && moveSizeDiffH <= 2, {
			sizeDiffW: round(moveSizeDiffW),
			sizeDiffH: round(moveSizeDiffH),
			before: { width: round(preMove.win.rect.width), height: round(preMove.win.rect.height) },
			after: { width: round(afterMove.win.rect.width), height: round(afterMove.win.rect.height) },
		});
		assertCheck('titlebar_move_above_dock', afterMove.win.rect.bottom <= moveDockTop + 2, {
			winBottom: round(afterMove.win.rect.bottom),
			dockTop: round(moveDockTop),
			clearancePx: round(moveDockTop - afterMove.win.rect.bottom),
		});

		// Step 7: On wince3 / wince500, click the guest Start button AFTER resizing to prove mouse accuracy.
		if (/wince3|wince500/i.test(preset)) {
			const startState = await page.eval(READ_STATE_EXPR);
			const c = startState.win.canvas;
			const painted = computePaintedCanvasRect(c.rect, c.width, c.height, c.objectFit);
			const guestW = c.width > 0 ? c.width : 800;
			const guestH = c.height > 0 ? c.height : 600;
			// WinCE 3.0 taskbar Start button spans x=2..50; CE 5.00 Start flag button spans x=0..22.
			const targetGuestX = /wince500/i.test(preset) ? 12 : 26;
			const targetGuestY = guestH - 13;
			const clickX = painted.left + (targetGuestX / guestW) * painted.width;
			const clickY = painted.top + (targetGuestY / guestH) * painted.height;

			const beforeStartBuf = await page.screenshot();
			const beforeStartPng = decodePng(beforeStartBuf);

			await page.mouse('mouseMoved', clickX, clickY, 'none', 0);
			await pause(120);
			await page.mouse('mousePressed', clickX, clickY, 'left', 1);
			await pause(160);
			await page.mouse('mouseReleased', clickX, clickY, 'left', 1);
			await pause(1500);
			await waitRafs(page, 2);

			const afterStartBuf = await page.screenshot(shotPath('start-menu'));
			const afterStartPng = decodePng(afterStartBuf);
			report.screenshots.startMenu = shotPath('start-menu');

			const popupRegion = {
				left: painted.left,
				top: painted.top + painted.height * 0.3,
				width: painted.width * 0.4,
				height: painted.height * 0.66,
			};
			const diff = diffRegion(beforeStartPng, afterStartPng, popupRegion, 24);
			const afterStartLit = analyzeRegion(afterStartPng, painted);
			assertCheck('wince_start_menu_opened', diff.changedShare >= 0.015 && afterStartLit.litShare >= 0.05, {
				clickHost: { x: round(clickX), y: round(clickY) },
				clickGuest: { x: targetGuestX, y: targetGuestY },
				paintedRect: {
					left: round(painted.left),
					top: round(painted.top),
					width: round(painted.width),
					height: round(painted.height),
				},
				...diff,
				litShare: afterStartLit.litShare,
			});
		}

		// Record any page errors/exceptions seen during the entire preset run.
		consoleErrors.push(...page.console.filter((line) => line.startsWith('error:')));
		runtimeExceptions.push(...page.errors);
		report.consoleErrors = consoleErrors;
		report.runtimeExceptions = runtimeExceptions;
		assertCheck('zero_runtime_exceptions', runtimeExceptions.length === 0, {
			count: runtimeExceptions.length,
			exceptions: runtimeExceptions,
		});
		report.passed = Object.values(report.assertions).every((a) => a.pass);
	} catch (err) {
		report.error = String(err && err.stack ? err.stack : err);
		report.consoleErrors = page.console.filter((line) => line.startsWith('error:'));
		report.runtimeExceptions = page.errors;
		report.passed = false;
	} finally {
		await page.close().catch(() => {});
	}
	return report;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const chromeBin = findChromeBinary(opts.chromeOverride);
	if (!chromeBin) {
		throw new Error('Could not locate Chrome/Chromium binary. Pass --chrome PATH or set VIBEOS_CHROME.');
	}
	process.env.VIBEOS_CHROME = chromeBin;
	fs.mkdirSync(opts.shotsDir, { recursive: true });

	const { launchBrowser, openPage, decodePng, pause } = await import('./cdp-browser.mjs');
	const cdpPort = opts.cdpPort ?? (await findFreePort());
	const server = await startDistServer(opts.distDir, opts.port);
	const browser = await launchBrowser(cdpPort, 'w23-resize-torture');

	const summary = {
		distDir: opts.distDir,
		shotsDir: opts.shotsDir,
		viewport: { width: opts.width, height: opts.height },
		chrome: chromeBin,
		browserVersion: browser.version,
		startedAt: new Date().toISOString(),
		presets: [],
		passed: false,
	};

	try {
		for (const preset of opts.presets) {
			const result = await runPreset(browser.endpoint, server.url, preset, opts, {
				openPage,
				decodePng,
				pause,
			});
			summary.presets.push(result);
		}
		summary.passed = summary.presets.length > 0 && summary.presets.every((p) => p.passed);
	} finally {
		summary.finishedAt = new Date().toISOString();
		await browser.close().catch(() => {});
		await server.close().catch(() => {});
	}

	const output = JSON.stringify(summary, null, 2);
	if (opts.jsonOut) {
		fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true });
		fs.writeFileSync(opts.jsonOut, output + '\n');
	}
	console.log(output);
	process.exitCode = summary.passed ? 0 : 1;
}

main().catch((err) => {
	console.error(JSON.stringify({ passed: false, error: String(err && err.stack ? err.stack : err) }, null, 2));
	process.exit(1);
});
