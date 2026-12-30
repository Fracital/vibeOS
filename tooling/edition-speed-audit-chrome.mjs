#!/usr/bin/env node
// Headless Chrome per-edition speed & health audit against dist/.
// Measures all 25 Windows presets: boot-to-first-nonblank-frame ms, steady-state
// MIPS, JIT active/hit% (if exposed), FPS, click-to-pixel-response ms, console
// errors, and status (ok/slow/black/error/timeout).
//
// Usage:
//   node tooling/edition-speed-audit-chrome.mjs
//     [--presets p1,p2,...] [--dist dist] [--out PATH.json]
//     [--boot-timeout 25000] [--sample-ms 4000] [--size 1280x800]
//     [--port 0] [--cdp-port N] [--chrome PATH]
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

const ALL_25_PRESETS = [
	'vibedos-win101',
	'vibedos-win203',
	'vibedos-win30',
	'vibedos-win31',
	'vibedos-win95',
	'vibedos-win98',
	'vibedos-winme',
	'vibedos-winnt31',
	'vibedos-winnt35',
	'vibedos-winnt4',
	'vibedos-reactos',
	'vibedos-win2k',
	'vibedos-win2k-smp',
	'vibedos-winxp',
	'vibedos-winxp-x64',
	'vibedos-tinyvista',
	'vibedos-wince100',
	'vibedos-wince200',
	'vibedos-wince211',
	'vibedos-wince3',
	'vibedos-wince420',
	'vibedos-wince500',
	'vibedos-wince600',
	'vibedos-wince700',
	'vibedos-wince800',
];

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
	const presetRaw = option('--presets', ALL_25_PRESETS.join(','));
	const presets = presetRaw
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
		.map((s) => (s.startsWith('vibedos-') ? s : `vibedos-${s}`));
	const [width, height] = option('--size', '1280x800').split('x').map(Number);
	return {
		presets,
		distDir: path.resolve(repoRoot, option('--dist', 'dist')),
		outJson: option('--out', null),
		width: Number.isFinite(width) && width > 0 ? Math.round(width) : 1280,
		height: Number.isFinite(height) && height > 0 ? Math.round(height) : 800,
		port: Number(option('--port', '0')),
		cdpPort: option('--cdp-port', null) ? Number(option('--cdp-port', '0')) : null,
		bootTimeoutMs: Number(option('--boot-timeout', '25000')),
		sampleMs: Number(option('--sample-ms', '4000')),
		chromeOverride: option('--chrome', null),
		profileDir: option('--profile-dir', path.join(os.homedir(), '.cache/vibebox/snapshots/ephemeral/chrome-audit')),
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
			// ignore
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
	if (n == null || !Number.isFinite(n)) return null;
	const p = 10 ** digits;
	return Math.round(n * p) / p;
}

function computePaintedCanvasRect(canvasRect, nativeW, nativeH, objectFit) {
	const { left, top, width, height } = canvasRect;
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
	const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 25000)));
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

function diffRegion(pngA, pngB, rect, threshold = 20) {
	const maxW = Math.min(pngA.width, pngB.width);
	const maxH = Math.min(pngA.height, pngB.height);
	const x0 = Math.max(0, Math.floor(rect.left));
	const y0 = Math.max(0, Math.floor(rect.top));
	const x1 = Math.min(maxW, Math.ceil(rect.left + rect.width));
	const y1 = Math.min(maxH, Math.ceil(rect.top + rect.height));
	if (x1 <= x0 || y1 <= y0) {
		return { totalPixels: 0, changedPixels: 0, changedShare: 0 };
	}
	const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 30000)));
	let total = 0;
	let changed = 0;
	for (let y = y0; y < y1; y += step) {
		const rowOffA = y * pngA.width;
		const rowOffB = y * pngB.width;
		for (let x = x0; x < x1; x += step) {
			const iA = (rowOffA + x) * 4;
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

const READ_VM_STATE_EXPR = `(() => {
	const rectObj = (el) => {
		if (!el) return null;
		const r = el.getBoundingClientRect();
		return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
	};
	const vmWindows = [...document.querySelectorAll('.vo-window[data-app-id="vibebox-runtime"]')]
		.filter((w) => !w.hidden && !w.classList.contains('vo-window-closing'));
	const win = vmWindows.at(-1) || null;
	if (!win) return { hasWindow: false };

	const candidates = [];
	const pushCanvas = (c, view, offset) => {
		if (!c) return;
		const r = rectObj(c);
		if (!r) return;
		const cs = view.getComputedStyle(c);
		if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;
		const rect = offset
			? { left: r.left + offset.left, top: r.top + offset.top, right: r.right + offset.left, bottom: r.bottom + offset.top, width: r.width, height: r.height }
			: r;
		candidates.push({
			width: c.width,
			height: c.height,
			objectFit: cs?.objectFit || 'contain',
			iframe: Boolean(offset),
			rect,
			area: rect.width * rect.height,
		});
	};
	for (const c of win.querySelectorAll('canvas.vibebox-canvas, .vibebox-screen canvas, canvas')) {
		pushCanvas(c, window, null);
	}
	const frame = win.querySelector('iframe.vibebox-runner-frame');
	try {
		if (frame?.contentDocument) {
			const fr = frame.getBoundingClientRect();
			const off = { left: fr.left, top: fr.top };
			for (const c of frame.contentDocument.querySelectorAll('canvas')) {
				pushCanvas(c, frame.contentWindow, off);
			}
		}
	} catch {}
	candidates.sort((a, b) => {
		// Prefer iframe canvases when native size > 300x150, else largest visible area.
		const aReal = a.width > 300 || a.height > 150 ? 1 : 0;
		const bReal = b.width > 300 || b.height > 150 ? 1 : 0;
		if (aReal !== bReal) return bReal - aReal;
		return b.area - a.area;
	});
	const bestCanvas = candidates[0] || null;
	const perfStrip = win.querySelector('.vb-perf-strip-metrics')?.textContent?.trim() || '';
	const statusBar = win.querySelector('.vibebox-statusbar')?.textContent?.trim() || '';
	const qemuMetric = win.querySelector('.qemu-gtk-status-metric')?.textContent?.trim() || '';
	const traces = Array.isArray(window.__vibeboxBootTraces)
		? window.__vibeboxBootTraces.slice(-1).map((t) => ({
				vmId: t.vmId,
				mode: t.mode,
				marks: t.marks || {},
		  }))
		: [];
	let iframeTraces = [];
	try {
		if (frame?.contentWindow && Array.isArray(frame.contentWindow.__vibeboxBootTraces)) {
			iframeTraces = frame.contentWindow.__vibeboxBootTraces.slice(-1).map((t) => ({
				vmId: t.vmId,
				mode: t.mode,
				marks: t.marks || {},
			}));
		}
	} catch {}
	return {
		hasWindow: true,
		title: win.querySelector('.vo-window-title')?.textContent?.trim() || '',
		perfStrip,
		statusBar,
		qemuMetric,
		traces: traces.length ? traces : iframeTraces,
		canvas: bestCanvas
			? {
					width: bestCanvas.width,
					height: bestCanvas.height,
					objectFit: bestCanvas.objectFit,
					iframe: bestCanvas.iframe,
					rect: bestCanvas.rect,
			  }
			: null,
		canvasCount: candidates.length,
	};
})()`;

function parseMips(text) {
	if (!text) return null;
	let m = /([\d.]+)\s*GIPS/i.exec(text);
	if (m) return Number(m[1]) * 1000;
	m = /([\d.]+)\s*MIPS/i.exec(text);
	if (m) return Number(m[1]);
	m = /([\d.]+)\s*KIPS/i.exec(text);
	if (m) return Number(m[1]) / 1000;
	m = /([\d.]+)\s*M\s*insns?\/s/i.exec(text);
	if (m) return Number(m[1]);
	return null;
}

function parseFps(text) {
	if (!text) return null;
	const m = /(?:Host\s+)?([\d.]+)\s*fps/i.exec(text);
	if (m) {
		const v = Number(m[1]);
		return Number.isFinite(v) ? v : null;
	}
	return null;
}

function parseJit(text) {
	if (!text) return { active: null, hitPct: null };
	let active = null;
	if (/jit[:\s]*(on|enabled|active|true)/i.test(text) || /\[jit\]/i.test(text) || /wasm-jit/i.test(text)) {
		active = true;
	} else if (/jit[:\s]*(off|disabled|false)/i.test(text) || /interp-only/i.test(text)) {
		active = false;
	}
	let hitPct = null;
	const hm = /jit[^\d%]{0,20}([\d.]+)\s*%/i.exec(text) || /hit[^\d%]{0,12}([\d.]+)\s*%/i.exec(text);
	if (hm) {
		const v = Number(hm[1]);
		if (Number.isFinite(v) && v >= 0 && v <= 100) hitPct = v;
	}
	return { active, hitPct };
}

async function openVibeBoxManager(page, pauseFn) {
	const shellEnd = Date.now() + 25000;
	while (Date.now() < shellEnd) {
		const shell = await page.eval(`document.querySelector('#vibeos-root')?.dataset.nativeShell ?? null`);
		if (shell === 'native' || shell === 'legacy') break;
		await pauseFn(200);
	}
	await page.eval(`document.querySelector('.vo-welcome .vo-welcome-button.vo-welcome-primary')?.click()`);
	await pauseFn(200);

	if (await page.eval(`Boolean(document.querySelector('.vibebox-vm-row'))`)) return true;

	const clickedDock = await page.eval(`(() => {
		const btn = document.querySelector('[data-app-id="emulator"]');
		if (btn && btn.getClientRects().length) { btn.click(); return true; }
		return false;
	})()`);
	if (clickedDock) {
		try {
			await page.waitFor(`Boolean(document.querySelector('.vibebox-vm-row'))`, 'vibeBox manager', 8000);
			return true;
		} catch {}
	}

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
			await page.waitFor(`Boolean(document.querySelector('.vibebox-vm-row'))`, 'vibeBox manager', 8000);
			return true;
		} catch {}
	}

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
		await page.waitFor(`Boolean(document.querySelector('.vibebox-vm-row'))`, 'vibeBox manager', 10000);
		return true;
	}

	throw new Error('Could not open vibeBox Manager');
}

async function launchVmPreset(page, preset, pauseFn) {
	const rowExpr = `Boolean(document.querySelector('.vibebox-vm-row[data-vm-id=${JSON.stringify(preset)}]'))`;
	let hasRow = await page.eval(rowExpr);
	for (let i = 0; i < 12 && !hasRow; i++) {
		await pauseFn(200);
		hasRow = await page.eval(rowExpr);
	}
	if (!hasRow) {
		await page.eval(`(() => {
			for (const hdr of document.querySelectorAll('.vibebox-vm-group-header, .vibebox-group-header')) {
				hdr.click();
			}
		})()`);
		await pauseFn(200);
		hasRow = await page.eval(rowExpr);
	}
	if (!hasRow) {
		const opened = await page.eval(`(() => {
			const api = window.vibeosApps;
			if (api && typeof api.open === 'function') { api.open('emulator', [${JSON.stringify(preset)}]); return true; }
			return false;
		})()`);
		if (opened) return 'apps-open';
		throw new Error(`Preset row not found for ${preset}`);
	}
	await page.eval(`(() => {
		const row = document.querySelector('.vibebox-vm-row[data-vm-id=${JSON.stringify(preset)}]');
		row.scrollIntoView({ block: 'center' });
		row.click();
	})()`);
	await pauseFn(150);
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

async function auditPreset(endpoint, baseUrl, preset, opts, helpers) {
	const { openPage, decodePng, pause } = helpers;
	const page = await openPage(endpoint, { width: opts.width, height: opts.height });
	const rec = {
		preset,
		status: 'error',
		bootToFirstNonBlankMs: null,
		steadyMips: null,
		jitActive: null,
		jitHitPct: null,
		fps: null,
		clickToPixelMs: null,
		litShare: null,
		canvasNative: null,
		engineLabel: null,
		telemetryText: null,
		traceMarks: null,
		consoleErrorCount: 0,
		consoleErrors: [],
		runtimeExceptions: [],
		error: null,
	};

	try {
		await page.goto(baseUrl);
		await page.waitFor(`document.querySelector('#vibeos-root')?.dataset.booted === 'true'`, 'desktop boot', 30000);
		await openVibeBoxManager(page, pause);

		const launchStart = Date.now();
		await launchVmPreset(page, preset, pause);

		// Wait up to bootTimeoutMs for canvas visible and non-black.
		const bootDeadline = launchStart + opts.bootTimeoutMs;
		let lastState = null;
		let lastLit = 0;
		let sawCanvas = false;
		let firstNonBlankMs = null;

		while (Date.now() < bootDeadline) {
			let state = null;
			try {
				state = await page.eval(READ_VM_STATE_EXPR);
			} catch {
				state = null;
			}
			if (state?.hasWindow) lastState = state;
			const canvas = state?.canvas;
			if (canvas && canvas.rect && canvas.rect.width >= 200 && canvas.rect.height >= 120) {
				sawCanvas = true;
				try {
					const buf = await page.screenshot();
					const png = decodePng(buf);
					const painted = computePaintedCanvasRect(canvas.rect, canvas.width, canvas.height, canvas.objectFit);
					const stats = analyzeRegion(png, painted);
					lastLit = stats.litShare;
					if (stats.litShare >= 0.05) {
						firstNonBlankMs = Date.now() - launchStart;
						lastState = state;
						break;
					}
				} catch {
					// transient capture error
				}
			}
			await pause(300);
		}

		rec.bootToFirstNonBlankMs = firstNonBlankMs;
		rec.litShare = lastLit;
		if (lastState?.canvas) {
			rec.canvasNative = `${lastState.canvas.width}x${lastState.canvas.height}`;
		}
		if (lastState?.traces?.length) {
			rec.traceMarks = lastState.traces[0].marks;
		}

		if (firstNonBlankMs === null) {
			rec.status = sawCanvas ? 'black' : 'timeout';
		} else {
			// Sample steady-state MIPS / FPS / JIT over opts.sampleMs
			const mipsSamples = [];
			const fpsSamples = [];
			let lastTelemetry = '';
			const sampleEnd = Date.now() + opts.sampleMs;
			let sampleFrames = 0;
			let prevSamplePng = null;
			const sampleCanvas = lastState.canvas;
			const samplePainted = computePaintedCanvasRect(
				sampleCanvas.rect,
				sampleCanvas.width,
				sampleCanvas.height,
				sampleCanvas.objectFit
			);

			while (Date.now() < sampleEnd) {
				await pause(500);
				try {
					const st = await page.eval(READ_VM_STATE_EXPR);
					if (st?.hasWindow) {
						lastState = st;
						const combined = [st.perfStrip, st.statusBar, st.qemuMetric].filter(Boolean).join(' | ');
						if (combined) lastTelemetry = combined;
						const m = parseMips(combined);
						if (m != null && m > 0) mipsSamples.push(m);
						const f = parseFps(combined);
						if (f != null && f >= 0) fpsSamples.push(f);
					}
					const buf = await page.screenshot();
					const png = decodePng(buf);
					if (prevSamplePng) {
						const d = diffRegion(prevSamplePng, png, samplePainted, 12);
						if (d.changedPixels > 0) sampleFrames++;
					}
					prevSamplePng = png;
				} catch {
					// ignore sample glitch
				}
			}

			const allLogs = page.console.join('\n');
			const combinedInfo = [lastTelemetry, allLogs].join('\n');

			if (mipsSamples.length === 0) {
				const logM = parseMips(allLogs);
				if (logM != null) mipsSamples.push(logM);
			}
			const jit = parseJit(combinedInfo);
			rec.jitActive = jit.active;
			rec.jitHitPct = jit.hitPct;
			rec.telemetryText = lastTelemetry.slice(0, 180) || null;
			if (/vibeDOS RS|vibe-rust/i.test(combinedInfo)) rec.engineLabel = 'rust';
			else if (/legacy/i.test(combinedInfo)) rec.engineLabel = 'legacy';
			else if (/vibeDOS/i.test(combinedInfo)) rec.engineLabel = 'vibedos';

			if (mipsSamples.length > 0) {
				rec.steadyMips = round(mipsSamples.reduce((a, b) => a + b, 0) / mipsSamples.length, 2);
			}
			if (fpsSamples.length > 0) {
				const nz = fpsSamples.filter((x) => x > 0);
				const arr = nz.length ? nz : fpsSamples;
				rec.fps = round(arr.reduce((a, b) => a + b, 0) / arr.length, 1);
			} else if (opts.sampleMs > 0) {
				rec.fps = round(sampleFrames / (opts.sampleMs / 1000), 1);
			}

			// Click-to-pixel-response probe: click bottom-left (Start button area) or center
			const c = lastState?.canvas;
			if (c && c.rect && c.rect.width > 100 && c.rect.height > 100) {
				const painted = computePaintedCanvasRect(c.rect, c.width, c.height, c.objectFit);
				const clickX = painted.left + Math.min(28, painted.width * 0.08);
				const clickY = painted.top + painted.height - Math.min(14, painted.height * 0.05);
				try {
					const beforePng = decodePng(await page.screenshot());
					const tClick = Date.now();
					await page.mouse('mouseMoved', clickX, clickY, 'none', 0);
					await page.mouse('mousePressed', clickX, clickY, 'left', 1);
					await pause(60);
					await page.mouse('mouseReleased', clickX, clickY, 'left', 1);

					const clickDeadline = tClick + 2500;
					while (Date.now() < clickDeadline) {
						await pause(120);
						const afterPng = decodePng(await page.screenshot());
						const diff = diffRegion(beforePng, afterPng, painted, 20);
						if (diff.changedShare >= 0.002) {
							rec.clickToPixelMs = Date.now() - tClick;
							break;
						}
					}
				} catch {
					// ignore click probe error
				}
			}

			if (rec.runtimeExceptions.length > 0) {
				rec.status = 'error';
			} else if (firstNonBlankMs > 12000 || (rec.steadyMips != null && rec.steadyMips < 2)) {
				rec.status = 'slow';
			} else {
				rec.status = 'ok';
			}
		}

		const cErrs = page.console.filter((line) => line.startsWith('error:'));
		rec.consoleErrors = cErrs.slice(0, 10);
		rec.consoleErrorCount = cErrs.length;
		rec.runtimeExceptions = page.errors.slice(0, 5);
		if (rec.runtimeExceptions.length > 0 && rec.status === 'ok') {
			rec.status = 'error';
		}
	} catch (err) {
		rec.error = String(err && err.message ? err.message : err);
		const cErrs = page.console.filter((line) => line.startsWith('error:'));
		rec.consoleErrors = cErrs.slice(0, 10);
		rec.consoleErrorCount = cErrs.length;
		rec.runtimeExceptions = page.errors.slice(0, 5);
		rec.status = /timed out/i.test(rec.error) ? 'timeout' : 'error';
	} finally {
		await page.close().catch(() => {});
	}

	return rec;
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	const chromeBin = findChromeBinary(opts.chromeOverride);
	if (!chromeBin) {
		throw new Error('Could not locate Chrome/Chromium binary.');
	}
	process.env.VIBEOS_CHROME = chromeBin;
	fs.mkdirSync(opts.profileDir, { recursive: true });
	process.env.VIBEOS_CHROME_PROFILE_DIR = opts.profileDir;

	const { launchBrowser, openPage, decodePng, pause } = await import('./cdp-browser.mjs');
	const cdpPort = opts.cdpPort ?? (await findFreePort());
	const server = await startDistServer(opts.distDir, opts.port);
	const browser = await launchBrowser(cdpPort, 'w25-speed-audit');

	const summary = {
		distDir: opts.distDir,
		chrome: chromeBin,
		browserVersion: browser.version,
		bootTimeoutMs: opts.bootTimeoutMs,
		sampleMs: opts.sampleMs,
		startedAt: new Date().toISOString(),
		results: [],
	};

	try {
		for (const preset of opts.presets) {
			const res = await auditPreset(browser.endpoint, server.url, preset, opts, {
				openPage,
				decodePng,
				pause,
			});
			summary.results.push(res);
			process.stderr.write(
				`[${summary.results.length}/${opts.presets.length}] ${preset}: status=${res.status} boot=${res.bootToFirstNonBlankMs ?? '-'}ms mips=${res.steadyMips ?? '-'} fps=${res.fps ?? '-'} click=${res.clickToPixelMs ?? '-'}ms errs=${res.consoleErrorCount}\n`
			);
		}
	} finally {
		summary.finishedAt = new Date().toISOString();
		await browser.close().catch(() => {});
		await server.close().catch(() => {});
		try {
			fs.rmSync(opts.profileDir, { recursive: true, force: true });
		} catch {}
	}

	const output = JSON.stringify(summary, null, 2);
	if (opts.outJson) {
		fs.mkdirSync(path.dirname(path.resolve(opts.outJson)), { recursive: true });
		fs.writeFileSync(opts.outJson, output + '\n');
	}
	console.log(output);
}

main().catch((err) => {
	console.error(JSON.stringify({ error: String(err && err.stack ? err.stack : err) }, null, 2));
	process.exit(1);
});
