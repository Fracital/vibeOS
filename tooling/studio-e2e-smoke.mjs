#!/usr/bin/env node
// Real end-to-end smoke and regression harness for Roblox Studio in vibeOS.
// Drives both:
//   1. The live web deployment (https://roblox.in.net/studiowin) in headless Chrome via CDP.
//   2. The real RobloxStudioBeta.exe (PE32) guest inside X86HleKernel resumed from a cached
//      authenticated HLE1 snapshot.
//
// Usage:
//   /home/dev/.local/opt/node/bin/node --experimental-transform-types tooling/studio-e2e-smoke.mjs
//   bash tooling/verify.sh studio-e2e
//
// Options:
//   --url=URL                  Live Windows Studio URL (default: https://roblox.in.net/studiowin)
//   --viewports=WxH,...        Comma-separated viewports (default: 1280x760,1440x900,1600x1000)
//   --auth-snapshot=PATH       Cached authenticated HLE1 snapshot path
//   --stage-dir=PATH           Staged Roblox Studio files directory
//   --report=PATH              Machine-readable JSON report path (default: tooling/studio-e2e-report.json)
//   --out-dir=PATH             Directory for diagnostic PNG screenshots (default: .studio-e2e-artifacts)
//   --chrome=PATH              Chrome/Chromium binary path (default: VIBEOS_CHROME or /opt/google/chrome/chrome)
//   --cdp-port=PORT            Headless Chrome CDP port (default: 9341)
//   --login-click=X,Y          Client coords of "Login via Browser" button on 0x10078 (default: 183,121)
//   --mouse-probes=X,Y;...     Semicolon-separated client coords on 0x10078 to probe
//   --view-tab=X,Y             Client coords of VIEW ribbon tab on 0x10024 (default: 268,13)
//   --explorer-btn=X,Y         Client coords of Explorer toggle on VIEW tab (default: 35,65)
//   --properties-btn=X,Y       Client coords of Properties toggle on VIEW tab (default: 102,65)
//   --skip-live                Skip live Chrome checks (for targeted debugging only)
//   --skip-guest               Skip Node X86HleKernel guest checks (for targeted debugging only)
//
// Exit code:
//   0 only when every check passes; 1 when any check fails or errors.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);

function argValue(name, fallback) {
	const prefix = `--${name}=`;
	const hit = process.argv.find((a) => a.startsWith(prefix));
	return hit ? hit.slice(prefix.length) : fallback;
}

function hasFlag(name) {
	return process.argv.includes(`--${name}`);
}

function parsePoint(str, fallback) {
	if (!str) return fallback;
	const parts = str.split(',').map((s) => Number(s.trim()));
	if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
		throw new Error(`Invalid point "${str}", expected X,Y`);
	}
	return { x: Math.round(parts[0]), y: Math.round(parts[1]) };
}

function parseViewports(str) {
	return str.split(',').map((item) => {
		const m = item.trim().match(/^(\d+)x(\d+)$/i);
		if (!m) throw new Error(`Invalid viewport "${item}", expected WxH`);
		return { width: Number(m[1]), height: Number(m[2]), label: `${m[1]}x${m[2]}` };
	});
}

function parseProbeList(str, loginPoint) {
	if (!str) {
		return [
			{ name: 'top_left', x: 20, y: 20 },
			{ name: 'center', x: 240, y: 86 },
			{ name: 'bottom_right', x: 400, y: 150 },
			{ name: 'login_via_browser_btn', x: loginPoint.x, y: loginPoint.y },
		];
	}
	return str.split(';').map((item, idx) => {
		const pt = parsePoint(item, null);
		return { name: `probe_${idx}`, x: pt.x, y: pt.y };
	});
}

function resolveChromeBinary() {
	const explicit = argValue('chrome', process.env.VIBEOS_CHROME || '');
	if (explicit && fs.existsSync(explicit)) return explicit;
	const candidates = [
		'/opt/google/chrome/chrome',
		path.join(process.env.HOME || '/home/dev', '.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'),
		path.join(process.env.HOME || '/home/dev', '.cache/ms-playwright/chromium-1243/chrome-linux64/chrome'),
	];
	for (const c of candidates) {
		if (fs.existsSync(c)) return c;
	}
	throw new Error(`No Chrome/Chromium binary found (checked: ${candidates.join(', ')})`);
}

const CONFIG = {
	url: argValue('url', 'https://roblox.in.net/studiowin'),
	viewports: parseViewports(argValue('viewports', '1280x760,1440x900,1600x1000')),
	authSnapshotPath: path.resolve(
		argValue(
			'auth-snapshot',
			'/home/dev/.gemini/antigravity/brain/ebccf6bd-f269-4fde-80f5-096026a8a542/scratch/auth-ready.hle1',
		),
	),
	stageDir: path.resolve(argValue('stage-dir', '/home/dev/.cache/vibeos-roblox-studio/stage')),
	reportPath: path.resolve(ROOT, argValue('report', 'tooling/studio-e2e-report.json')),
	outDir: path.resolve(ROOT, argValue('out-dir', '.studio-e2e-artifacts')),
	cdpPort: Number(argValue('cdp-port', '9341')),
	jitTiering: argValue('jit', 'eager'),
	loginClick: parsePoint(argValue('login-click', '183,121'), { x: 183, y: 121 }),
	viewTab: parsePoint(argValue('view-tab', '268,13'), { x: 268, y: 13 }),
	explorerBtn: parsePoint(argValue('explorer-btn', '35,65'), { x: 35, y: 65 }),
	propertiesBtn: parsePoint(argValue('properties-btn', '102,65'), { x: 102, y: 65 }),
	skipLive: hasFlag('skip-live'),
	skipGuest: hasFlag('skip-guest'),
};
CONFIG.mouseProbes = parseProbeList(argValue('mouse-probes', ''), CONFIG.loginClick);

const MINIMAL_RBXLX = `<roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.roblox.com/roblox.xsd" version="4">
  <External>null</External>
  <External>nil</External>
  <Item class="Workspace" referent="RBX0">
    <Properties>
      <string name="Name">Workspace</string>
    </Properties>
    <Item class="Part" referent="RBX1">
      <Properties>
        <string name="Name">Baseplate</string>
        <bool name="Anchored">true</bool>
      </Properties>
    </Item>
    <Item class="Script" referent="RBX2">
      <Properties>
        <string name="Name">HelloScript</string>
        <ProtectedString name="Source"><![CDATA[print("Hello from vibeOS Roblox Studio")]]></ProtectedString>
      </Properties>
    </Item>
  </Item>
</roblox>
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Minimal PNG encoder for diagnostic screenshots from guest framebuffers.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let b = 0; b < 8; b++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
	const t = Buffer.from(type, 'ascii');
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length, 0);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
	return Buffer.concat([len, t, data, crc]);
}
function encodeRgbaPng(width, height, rgba) {
	const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0;
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}
	return Buffer.concat([
		sig,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function countNonWhite(rgba, step = 16) {
	let n = 0;
	for (let i = 0; i < rgba.length; i += step * 4) {
		if (rgba[i + 3] > 0 && (rgba[i] < 245 || rgba[i + 1] < 245 || rgba[i + 2] < 245)) n++;
	}
	return n;
}

function inspectRegionPixels(width, height, rgba, rect) {
	const x0 = Math.max(0, Math.min(width, Math.floor(rect.x)));
	const y0 = Math.max(0, Math.min(height, Math.floor(rect.y)));
	const x1 = Math.max(x0, Math.min(width, Math.floor(rect.x + rect.w)));
	const y1 = Math.max(y0, Math.min(height, Math.floor(rect.y + rect.h)));
	let sampled = 0;
	let nonWhite = 0;
	let nonBlack = 0;
	const uniqueColors = new Set();
	for (let y = y0; y < y1; y += 2) {
		for (let x = x0; x < x1; x += 2) {
			const i = (y * width + x) * 4;
			const r = rgba[i];
			const g = rgba[i + 1];
			const b = rgba[i + 2];
			const a = rgba[i + 3];
			if (a === 0) continue;
			sampled++;
			if (r < 245 || g < 245 || b < 245) nonWhite++;
			if (r > 12 || g > 12 || b > 12) nonBlack++;
			if (uniqueColors.size < 256) {
				uniqueColors.add(((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3));
			}
		}
	}
	return { sampled, nonWhite, nonBlack, uniqueColors: uniqueColors.size };
}

function compositeWindowTree(k, rootWin) {
	const rootFb = k.getWindowFramebuffer(rootWin.hwnd);
	if (!rootFb || rootFb.width <= 0 || rootFb.height <= 0) return null;
	const W = rootFb.width;
	const H = rootFb.height;
	const out = new Uint8Array(rootFb.rgba);
	function blitChild(w, offX, offY) {
		if (!w.visible) return;
		const cx = offX + w.rect.left;
		const cy = offY + w.rect.top;
		const fb = k.getWindowFramebuffer(w.hwnd);
		if (fb && fb.width > 0 && fb.height > 0 && countNonWhite(fb.rgba) > 0) {
			for (let y = 0; y < fb.height; y++) {
				const dy = cy + y;
				if (dy < 0 || dy >= H) continue;
				for (let x = 0; x < fb.width; x++) {
					const dx = cx + x;
					if (dx < 0 || dx >= W) continue;
					const si = (y * fb.width + x) * 4;
					const a = fb.rgba[si + 3];
					if (a === 0) continue;
					const di = (dy * W + dx) * 4;
					if (a === 255) {
						out[di] = fb.rgba[si];
						out[di + 1] = fb.rgba[si + 1];
						out[di + 2] = fb.rgba[si + 2];
						out[di + 3] = 255;
					} else {
						const inv = 255 - a;
						out[di] = (fb.rgba[si] * a + out[di] * inv) >> 8;
						out[di + 1] = (fb.rgba[si + 1] * a + out[di + 1] * inv) >> 8;
						out[di + 2] = (fb.rgba[si + 2] * a + out[di + 2] * inv) >> 8;
						out[di + 3] = 255;
					}
				}
			}
		}
		for (const c of w.children || []) blitChild(c, cx, cy);
	}
	for (const c of rootWin.children || []) blitChild(c, 0, 0);
	return { width: W, height: H, rgba: out };
}

function flattenWindowTree(windows) {
	const out = [];
	function walk(w, offX, offY) {
		const rx = offX + w.rect.left;
		const ry = offY + w.rect.top;
		const rw = w.rect.right - w.rect.left;
		const rh = w.rect.bottom - w.rect.top;
		out.push({
			hwnd: w.hwnd,
			hwndHex: '0x' + w.hwnd.toString(16),
			parentHwnd: w.parentHwnd,
			visible: w.visible,
			className: w.className || '',
			text: w.text || '',
			localRect: {
				left: w.rect.left,
				top: w.rect.top,
				right: w.rect.right,
				bottom: w.rect.bottom,
				w: rw,
				h: rh,
			},
			absRect: { x: rx, y: ry, w: rw, h: rh },
		});
		for (const c of w.children || []) walk(c, rx, ry);
	}
	for (const w of windows) walk(w, 0, 0);
	return out;
}

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const norm = (p) => {
		const s = String(p || '/').replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase();
		return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s || '/';
	};
	return {
		async exists(p) {
			const np = norm(p);
			return dirs.has(np) || files.has(np);
		},
		async isDirectory(p) {
			return dirs.has(norm(p));
		},
		async stat(p) {
			const np = norm(p);
			if (dirs.has(np)) return { type: 'dir', isDirectory: true, isFile: false, size: 0, mtimeMs: 0 };
			const b = files.get(np);
			if (b) return { type: 'file', isDirectory: false, isFile: true, size: b.byteLength, mtimeMs: 0 };
			throw Object.assign(new Error(`ENOENT: ${np}`), { code: 'ENOENT' });
		},
		async mkdir(p) {
			let cur = '';
			for (const part of norm(p).split('/').filter(Boolean)) {
				cur += '/' + part;
				dirs.add(cur);
			}
		},
		async readdir(p) {
			const np = norm(p);
			const prefix = np === '/' ? '/' : np + '/';
			const out = new Set();
			for (const d of dirs) {
				if (d.startsWith(prefix)) {
					const r = d.slice(prefix.length);
					if (r && !r.includes('/')) out.add(r);
				}
			}
			for (const f of files.keys()) {
				if (f.startsWith(prefix)) {
					const r = f.slice(prefix.length);
					if (r && !r.includes('/')) out.add(r);
				}
			}
			return [...out];
		},
		async readFileBytes(p) {
			const b = files.get(norm(p));
			if (!b) throw Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
			return new Uint8Array(b);
		},
		async readFile(p) {
			return new TextDecoder().decode(await this.readFileBytes(p));
		},
		async writeFileBytes(p, data) {
			const np = norm(p);
			const idx = np.lastIndexOf('/');
			if (idx > 0) await this.mkdir(np.slice(0, idx));
			files.set(np, new Uint8Array(data));
		},
		async writeFile(p, text) {
			await this.writeFileBytes(p, new TextEncoder().encode(String(text)));
		},
		async unlink(p) {
			files.delete(norm(p));
		},
		async rmdir(p) {
			dirs.delete(norm(p));
		},
		async rm(p) {
			files.delete(norm(p));
			dirs.delete(norm(p));
		},
		async rename(a, b) {
			const na = norm(a);
			const nb = norm(b);
			const data = files.get(na);
			if (data) {
				files.set(nb, data);
				files.delete(na);
			}
		},
	};
}

async function mountStageDir(nt, cwdPosix, stageDir) {
	const addFile = async (diskPath, relDest) => {
		if (!fs.existsSync(diskPath)) return;
		const posixPath = /^[A-Za-z]:[\\/]/.test(relDest)
			? nt.objectManager.windowsToPosix(relDest)
			: `${cwdPosix}/${relDest.replace(/\\/g, '/').replace(/^\/+/, '')}`;
		await nt.fs.writeFileBytes(posixPath, fs.readFileSync(diskPath));
	};
	const addDir = async (relDir) => {
		const root = path.join(stageDir, relDir);
		if (!fs.existsSync(root)) return;
		const walk = async (d, prefix) => {
			for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
				const full = path.join(d, entry.name);
				const r = `${prefix}/${entry.name}`;
				if (entry.isDirectory()) await walk(full, r);
				else if (entry.isFile()) await addFile(full, r);
			}
		};
		await walk(root, relDir);
	};
	for (const f of ['AppSettings.xml', 'GlobalSettings_13.xml', 'RobloxStudioRibbon.xml', 'ReflectionMetadata.xml']) {
		await addFile(path.join(stageDir, f), f);
	}
	await addFile(
		path.join(stageDir, 'GlobalSettings_13.xml'),
		'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml',
	);
	for (const d of [
		'Qml',
		'ssl',
		'Places',
		'Plugins',
		'BuiltInPlugins',
		'BuiltInStandalonePlugins',
		'ClientSettings',
		'ApplicationConfig',
		'content',
		'PlatformContent',
		'shaders',
	]) {
		await addDir(d);
	}
	await nt.fs.writeFile(`${cwdPosix}/Places/baseplate.rbxlx`, MINIMAL_RBXLX);
}

const checks = [];
function recordCheck(name, pass, measured, expected, diagnosis = null) {
	const entry = {
		name,
		pass: Boolean(pass),
		measured,
		expected,
		...(diagnosis ? { diagnosis } : {}),
	};
	checks.push(entry);
	const tag = entry.pass ? 'PASS' : 'FAIL';
	console.log(`[${tag}] ${name}${diagnosis ? ` -- ${diagnosis}` : ''}`);
	return entry;
}

// ---------------------------------------------------------------------------
// Phase A: Live site checks (https://roblox.in.net/studiowin in real Chrome)
// ---------------------------------------------------------------------------
async function runLiveChecks() {
	process.env.VIBEOS_CHROME = resolveChromeBinary();
	const { launchBrowser, openPage, decodePng } = await import('./cdp-browser.mjs');

	const browser = await launchBrowser(CONFIG.cdpPort, 'studio-e2e');
	const firstVp = CONFIG.viewports[0];
	const reqUrls = new Map();
	const networkFailures = [];
	const apiNetworkLog = [];
	const page = await openPage(browser.endpoint, {
		width: firstVp.width,
		height: firstVp.height,
		onEvent: (msg) => {
			if (msg.method === 'Network.requestWillBeSent') {
				const url = msg.params.request?.url || '';
				reqUrls.set(msg.params.requestId, { url, method: msg.params.request?.method || 'GET' });
			} else if (msg.method === 'Network.responseReceived') {
				const info = reqUrls.get(msg.params.requestId);
				const url = msg.params.response?.url || info?.url || '';
				if (/oauth|plugin-permissions|groups|datastore|users|roblox\.com/i.test(url)) {
					apiNetworkLog.push({
						method: info?.method || 'GET',
						url,
						status: msg.params.response?.status ?? null,
					});
				}
			} else if (msg.method === 'Network.loadingFailed') {
				const info = reqUrls.get(msg.params.requestId);
				networkFailures.push({
					url: info?.url || msg.params.requestId,
					errorText: msg.params.errorText || 'unknown',
					canceled: Boolean(msg.params.canceled),
				});
			}
		},
	});
	await page.send('Network.enable');

	let liveOAuthInfo = null;
	const liveMeta = {
		startedAt: new Date().toISOString(),
		finishedAt: null,
		runtimeJsEtagBefore: null,
		runtimeJsEtagAfter: null,
		runtimeJsSha256: null,
		straddledDeploy: false,
		apiNetworkLog,
		liveConsoleVerbatim: [],
		guestLogsVerbatim: [],
		cloudHttpFindings: [],
		webView2Iframes: [],
		fbUpdatesTotal: 0,
		resizeFbDeltas: [],
		insnRatePerSec: 0,
	};

	const fetchRuntimeEtag = async () => {
		try {
			const origin = new URL(CONFIG.url).origin;
			const res = await fetch(`${origin}/vibestudio-runtime/vibestudio-runtime.js`, { method: 'HEAD' });
			return res.headers.get('etag') || res.headers.get('last-modified') || String(res.status);
		} catch {
			return null;
		}
	};
	liveMeta.runtimeJsEtagBefore = await fetchRuntimeEtag();
	try {
		const origin = new URL(CONFIG.url).origin;
		const res = await fetch(`${origin}/vibestudio-runtime/vibestudio-runtime.js`);
		if (res.ok) {
			const buf = Buffer.from(await res.arrayBuffer());
			liveMeta.runtimeJsSha256 = crypto.createHash('sha256').update(buf).digest('hex');
		}
	} catch {
		// ignore
	}

	try {
		const tNav0 = Date.now();
		await page.goto(CONFIG.url);

		// Wait for __RBX_STUDIO_RUNTIME__.stage === 'running'
		let diag = null;
		for (let i = 0; i < 120; i++) {
			await sleep(500);
			try {
				diag = await page.eval(`(() => {
					const d = window.__RBX_STUDIO_RUNTIME__;
					if (!d) return null;
					return {
						buildId: d.buildId,
						stage: d.stage,
						error: d.error,
						exited: d.exited,
						exitCode: d.exitCode,
						resumeMs: d.resumeMs,
						decodeMs: d.decodeMs,
						windowCount: d.windowCount,
						visibleWindowCount: d.visibleWindowCount,
						osWasmLoaded: d.osWasmLoaded,
						osWasmTotal: d.osWasmTotal,
						framebufferUpdates: d.framebufferUpdates,
						instructions: d.instructions,
						lastResize: d.lastResize,
						windowTitles: d.windowTitles,
						hasGuestInputState: typeof d.getGuestInputState === 'function',
					};
				})()`);
			} catch {
				diag = null;
			}
			if (diag && (diag.stage === 'running' || diag.stage === 'error' || diag.stage === 'exited')) {
				if (diag.stage === 'running' && diag.visibleWindowCount >= 2 && diag.framebufferUpdates > 0) {
					break;
				}
				if (diag.stage !== 'running') break;
			}
		}
		await sleep(1200);
		diag = await page.eval(`(() => {
			const d = window.__RBX_STUDIO_RUNTIME__;
			if (!d) return null;
			return {
				buildId: d.buildId,
				stage: d.stage,
				error: d.error,
				exited: d.exited,
				exitCode: d.exitCode,
				resumeMs: d.resumeMs,
				decodeMs: d.decodeMs,
				windowCount: d.windowCount,
				visibleWindowCount: d.visibleWindowCount,
				osWasmLoaded: d.osWasmLoaded,
				osWasmTotal: d.osWasmTotal,
				framebufferUpdates: d.framebufferUpdates,
				instructions: d.instructions,
				lastResize: d.lastResize,
				windowTitles: d.windowTitles,
				hasGuestInputState: typeof d.getGuestInputState === 'function',
			};
		})()`).catch(() => diag);
		const bootWallMs = Date.now() - tNav0;

		// Check 1: live_boot_and_window_inventory
		const bootOk = Boolean(
			diag &&
				diag.stage === 'running' &&
				diag.error === null &&
				diag.exited === false &&
				diag.windowCount >= 7 &&
				diag.visibleWindowCount >= 2 &&
				diag.osWasmTotal >= 38 &&
				diag.osWasmLoaded === diag.osWasmTotal &&
				diag.instructions > 0 &&
				page.errors.length === 0,
		);
		recordCheck(
			'live_boot_and_window_inventory',
			bootOk,
			{
				url: CONFIG.url,
				bootWallMs,
				diag,
				pageErrorCount: page.errors.length,
				pageErrors: page.errors.slice(0, 5),
				networkFailures: networkFailures.slice(0, 10),
				consoleTail: page.console.slice(-10),
			},
			{
				stage: 'running',
				error: null,
				exited: false,
				windowCountMin: 7,
				visibleWindowCountMin: 2,
				osWasm: '38/38',
				instructionsGt: 0,
				pageErrorCount: 0,
			},
			bootOk
				? null
				: `Live boot failed or incomplete: stage=${diag?.stage}, error=${diag?.error}, windows=${diag?.windowCount}/${diag?.visibleWindowCount}, osWasm=${diag?.osWasmLoaded}/${diag?.osWasmTotal}, pageErrors=${page.errors.length}`,
		);

		// Helper to probe DOM windows, child canvases, and guest origins at the current viewport.
		const probeViewportDom = async () =>
			page.eval(`(() => {
				const d = window.__RBX_STUDIO_RUNTIME__;
				const guestInput = typeof d?.getGuestInputState === 'function' ? d.getGuestInputState() : null;
				const normHwnd = (raw) => {
					if (!raw) return null;
					const n = Number(raw);
					return Number.isFinite(n) ? '0x' + n.toString(16) : String(raw).toLowerCase();
				};
				const byHwnd = {};
				for (const el of document.querySelectorAll('[data-hwnd]')) {
					const r = el.getBoundingClientRect();
					const hwnd = normHwnd(el.dataset.hwnd);
					byHwnd[hwnd] = {
						tag: el.tagName,
						cls: el.className,
						rect: {
							left: Math.round(r.left),
							top: Math.round(r.top),
							right: Math.round(r.right),
							bottom: Math.round(r.bottom),
							w: Math.round(r.width),
							h: Math.round(r.height),
						},
					};
				}
				const childCanvases = [...document.querySelectorAll('canvas.w32-child-canvas')].map((c) => {
					const r = c.getBoundingClientRect();
					const cs = getComputedStyle(c);
					return {
						hwnd: normHwnd(c.dataset.hwnd || c.closest('[data-hwnd]')?.dataset?.hwnd),
						cls: c.className,
						attrW: c.width,
						attrH: c.height,
						cssW: Math.round(r.width),
						cssH: Math.round(r.height),
						left: Math.round(r.left),
						top: Math.round(r.top),
						right: Math.round(r.right),
						bottom: Math.round(r.bottom),
						inlineW: c.style.width || '',
						inlineH: c.style.height || '',
						computedObjectFit: cs.objectFit,
					};
				});
				return {
					innerWidth: window.innerWidth,
					innerHeight: window.innerHeight,
					lastResize: d?.lastResize || null,
					byHwnd,
					childCanvases,
					guestOrigins: guestInput?.windowOrigins || [],
				};
			})()`);

		// Check 2 & Check 4: 1:1 child canvas + banner vignette across all configured viewports
		const viewportResults = [];
		const vignetteResults = [];
		let allCanvas1to1 = true;
		let allVignetteOk = true;
		const canvasFailures = [];
		const vignetteFailures = [];

		for (const vp of CONFIG.viewports) {
			const preResizeState = await page.eval(`(() => {
				const d = window.__RBX_STUDIO_RUNTIME__;
				return { fb: d?.framebufferUpdates || 0, insns: d?.instructions || 0, t: performance.now() };
			})()`).catch(() => ({ fb: 0, insns: 0, t: 0 }));

			await page.send('Emulation.setDeviceMetricsOverride', {
				width: vp.width,
				height: vp.height,
				deviceScaleFactor: 1,
				mobile: false,
			});
			await page.eval(`window.dispatchEvent(new Event('resize'))`);

			const expected74W = vp.width - 2;
			const expected74H = vp.height - 5;
			let domProbe = null;
			for (let i = 0; i < 25; i++) {
				await sleep(250);
				domProbe = await probeViewportDom();
				const c74 = domProbe.childCanvases.find((c) => c.hwnd === '0x10074');
				if (c74 && c74.attrW === expected74W && c74.attrH === expected74H && c74.cssW === expected74W && c74.cssH === expected74H) {
					break;
				}
			}
			// Give the guest one extra beat to finish painting the resized QQuickView framebuffer.
			await sleep(450);
			domProbe = await probeViewportDom();

			const postResizeState = await page.eval(`(() => {
				const d = window.__RBX_STUDIO_RUNTIME__;
				return { fb: d?.framebufferUpdates || 0, insns: d?.instructions || 0, t: performance.now() };
			})()`).catch(() => ({ fb: 0, insns: 0, t: 0 }));
			const fbDelta = postResizeState.fb - preResizeState.fb;
			const insnDelta = postResizeState.insns - preResizeState.insns;
			const wallSec = Math.max(0.001, (postResizeState.t - preResizeState.t) / 1000);
			liveMeta.resizeFbDeltas.push({
				viewport: vp.label,
				fbDelta,
				insnDelta,
				wallSec: Number(wallSec.toFixed(3)),
				mips: Number((insnDelta / wallSec / 1e6).toFixed(2)),
			});
			liveMeta.fbUpdatesTotal = postResizeState.fb;

			const c74 = domProbe.childCanvases.find((c) => c.hwnd === '0x10074') || null;
			const w24Origin = domProbe.guestOrigins.find((o) => o.hwnd === 0x10024) || null;
			const w6cOrigin = domProbe.guestOrigins.find((o) => o.hwnd === 0x1006c) || null;
			const w5cOrigin = domProbe.guestOrigins.find((o) => o.hwnd === 0x1005c) || null;
			const w74Origin = domProbe.guestOrigins.find((o) => o.hwnd === 0x10074) || null;

			const visibleChildCanvases = domProbe.childCanvases.filter((c) => c.cssW > 0 && c.cssH > 0);
			const mismatchedCanvases = visibleChildCanvases.filter((c) => c.attrW !== c.cssW || c.attrH !== c.cssH);

			const vpCanvasOk = Boolean(
				c74 &&
					c74.attrW === expected74W &&
					c74.attrH === expected74H &&
					c74.cssW === expected74W &&
					c74.cssH === expected74H &&
					mismatchedCanvases.length === 0 &&
					(!w24Origin || (w24Origin.width === vp.width && w24Origin.height === vp.height)),
			);
			if (!vpCanvasOk) {
				allCanvas1to1 = false;
				canvasFailures.push(
					`${vp.label}: 0x10074=${c74 ? `${c74.attrW}x${c74.attrH} css=${c74.cssW}x${c74.cssH}` : 'missing'} (expected ${expected74W}x${expected74H}), 0x10024=${w24Origin ? `${w24Origin.width}x${w24Origin.height}` : 'missing'}, mismatched=${mismatchedCanvases.length}`,
				);
			}
			viewportResults.push({
				viewport: vp.label,
				expected0x10074: { w: expected74W, h: expected74H },
				win0x10024: w24Origin ? { w: w24Origin.width, h: w24Origin.height } : null,
				win0x1006c: w6cOrigin ? { w: w6cOrigin.width, h: w6cOrigin.height } : null,
				win0x1005c: w5cOrigin ? { w: w5cOrigin.width, h: w5cOrigin.height } : null,
				win0x10074Guest: w74Origin ? { w: w74Origin.width, h: w74Origin.height } : null,
				canvas0x10074: c74,
				mismatchedCanvases,
				pass: vpCanvasOk,
			});

			// Capture real screenshot for right banner edge vignette check
			const pngBuf = await page.screenshot(path.join(CONFIG.outDir, `live-${vp.label}.png`));
			const decoded = decodePng(pngBuf);
			const edgeX = c74 ? Math.min(decoded.width - 1, Math.max(0, c74.right - 2)) : decoded.width - 3;
			const sampleYs = [
				Math.min(decoded.height - 1, 30),
				Math.min(decoded.height - 1, 60),
				Math.min(decoded.height - 1, 90),
			];
			const samples = sampleYs.map((sy) => {
				const [r, g, b] = decoded.pixel(edgeX, sy);
				return { x: edgeX, y: sy, r, g, b, pass: r < 40 && b > r + 8 };
			});
			// Also sample the rightmost viewport pixel at y=60 to catch any white gap outside 0x10074
			const vpEdgeRgb = decoded.pixel(decoded.width - 2, Math.min(decoded.height - 1, 60));
			const vpVignetteOk = samples.some((s) => s.pass) && samples.every((s) => !(s.r > 240 && s.g > 240 && s.b > 240));
			if (!vpVignetteOk) {
				allVignetteOk = false;
				vignetteFailures.push(
					`${vp.label}: right banner edge samples=${JSON.stringify(samples)}`,
				);
			}
			vignetteResults.push({
				viewport: vp.label,
				screenshot: path.join(CONFIG.outDir, `live-${vp.label}.png`),
				edgeX,
				samples,
				viewportRightEdgePixel: { x: decoded.width - 2, y: 120, r: vpEdgeRgb[0], g: vpEdgeRgb[1], b: vpEdgeRgb[2] },
				pass: vpVignetteOk,
			});
		}

		recordCheck(
			'live_child_canvas_1to1_all_viewports',
			allCanvas1to1,
			viewportResults,
			{
				rule: '0x10024 == WxH, 0x10074 attrW==cssW==W-2 and attrH==cssH==H-5, all visible .w32-child-canvas 1:1',
				viewports: CONFIG.viewports.map((v) => v.label),
			},
			allCanvas1to1 ? null : canvasFailures.join('; '),
		);

		// Check 3: live_no_stretch_fake_in_dom
		const domStretchAudit = await page.eval(`(() => {
			const badRules = [];
			for (const sheet of [...document.styleSheets]) {
				let rules = [];
				try {
					rules = [...sheet.cssRules];
				} catch {
					continue;
				}
				for (const r of rules) {
					const txt = r.cssText || '';
					if (/\\.w32-snap-flush\\s*>\\s*\\.w32-child-canvas/i.test(txt)) {
						badRules.push(txt.slice(0, 200));
					}
				}
			}
			const stretchedCanvases = [...document.querySelectorAll('canvas.w32-child-canvas')].filter((c) => {
				const r = c.getBoundingClientRect();
				return (
					c.style.width === '100%' ||
					c.style.height === '100%' ||
					(r.width > 0 && r.height > 0 && (Math.round(r.width) !== c.width || Math.round(r.height) !== c.height))
				);
			}).map((c) => ({
				hwnd: c.dataset.hwnd || null,
				attrW: c.width,
				attrH: c.height,
				inlineW: c.style.width,
				inlineH: c.style.height,
			}));
			return { badRules, stretchedCanvases };
		})()`);

		const rendererSrc = fs.readFileSync(path.join(ROOT, 'src/nt/x86hle/htmlRenderer.ts'), 'utf8');
		const hasKnownFlushed = /\bknownFlushed\b/.test(rendererSrc);
		const hasStretchRuleSrc = /\.w32-snap-flush\s*>\s*\.w32-child-canvas/.test(rendererSrc);
		const hasUnscaledMouseMapping =
			/ev\.clientX\s*-\s*rect\.left/.test(rendererSrc) && /ev\.clientY\s*-\s*rect\.top/.test(rendererSrc);

		const noStretchOk = Boolean(
			domStretchAudit.badRules.length === 0 &&
				domStretchAudit.stretchedCanvases.length === 0 &&
				!hasKnownFlushed &&
				!hasStretchRuleSrc &&
				hasUnscaledMouseMapping,
		);
		recordCheck(
			'live_no_stretch_fake_in_dom',
			noStretchOk,
			{
				domBadRules: domStretchAudit.badRules,
				domStretchedCanvases: domStretchAudit.stretchedCanvases,
				sourceHasKnownFlushed: hasKnownFlushed,
				sourceHasStretchRule: hasStretchRuleSrc,
				sourceHasUnscaledMouseMapping: hasUnscaledMouseMapping,
			},
			{
				domBadRules: 0,
				domStretchedCanvases: 0,
				sourceHasKnownFlushed: false,
				sourceHasStretchRule: false,
				sourceHasUnscaledMouseMapping: true,
			},
			noStretchOk
				? null
				: `Stretch fake regression detected in DOM or src/nt/x86hle/htmlRenderer.ts (badRules=${domStretchAudit.badRules.length}, stretched=${domStretchAudit.stretchedCanvases.length}, knownFlushed=${hasKnownFlushed}, stretchRuleSrc=${hasStretchRuleSrc}, unscaledMouse=${hasUnscaledMouseMapping})`,
		);

		recordCheck(
			'live_banner_vignette_no_white_strip',
			allVignetteOk,
			vignetteResults,
			{ criterion: 'r < 40 && b > r + 8 on right banner edge (not rgb(255,255,255))' },
			allVignetteOk ? null : vignetteFailures.join('; '),
		);

		// Check 5: live_mouse_mapping_and_login_button_reaction (at 1600x1000, or last viewport)
		const mouseVp = CONFIG.viewports.find((v) => v.width === 1600 && v.height === 1000) || CONFIG.viewports.at(-1);
		if (mouseVp.width !== CONFIG.viewports.at(-1).width || mouseVp.height !== CONFIG.viewports.at(-1).height) {
			await page.send('Emulation.setDeviceMetricsOverride', {
				width: mouseVp.width,
				height: mouseVp.height,
				deviceScaleFactor: 1,
				mobile: false,
			});
			await page.eval(`window.dispatchEvent(new Event('resize'))`);
			await sleep(600);
		}

		const loginWinInfo = await page.eval(`(() => {
			const d = window.__RBX_STUDIO_RUNTIME__;
			const st = typeof d?.getGuestInputState === 'function' ? d.getGuestInputState() : null;
			const origin = st?.windowOrigins?.find((o) => o.hwnd === 0x10078) || null;
			const winEl =
				document.querySelector('.w32-window[data-hwnd="65656"]') ||
				document.querySelector('.w32-window[data-hwnd="0x10078"]');
			const canvasEl = winEl?.querySelector('canvas.w32-gdi-canvas') || null;
			const wr = winEl ? winEl.getBoundingClientRect() : null;
			const cr = canvasEl ? canvasEl.getBoundingClientRect() : null;
			return {
				hasGetGuestInputState: typeof d?.getGuestInputState === 'function',
				guestOrigin: origin,
				domWindowRect: wr ? { left: Math.round(wr.left), top: Math.round(wr.top), width: Math.round(wr.width), height: Math.round(wr.height) } : null,
				domCanvasRect: cr ? { left: Math.round(cr.left), top: Math.round(cr.top), width: Math.round(cr.width), height: Math.round(cr.height), attrW: canvasEl.width, attrH: canvasEl.height } : null,
			};
		})()`);

		const deltaTable = [];
		let mouseMappingOk = false;
		let clickReaction = null;
		let mouseDiag = null;

		if (!loginWinInfo.hasGetGuestInputState) {
			mouseDiag = 'Live runtime does not expose window.__RBX_STUDIO_RUNTIME__.getGuestInputState()';
		} else if (!loginWinInfo.domCanvasRect || !loginWinInfo.guestOrigin) {
			mouseDiag = `Login dialog 0x10078 missing from DOM or guest windowOrigins: ${JSON.stringify(loginWinInfo)}`;
		} else {
			const cr = loginWinInfo.domCanvasRect;
			let allDeltasWithin1Px = true;
			for (const probe of CONFIG.mouseProbes) {
				const pageX = Math.round(cr.left + probe.x);
				const pageY = Math.round(cr.top + probe.y);
				await page.mouse('mouseMoved', pageX, pageY, 'none', 0);
				await sleep(120);
				const st = await page.eval(`window.__RBX_STUDIO_RUNTIME__.getGuestInputState()`);
				const origin = st.windowOrigins.find((o) => o.hwnd === 0x10078) || loginWinInfo.guestOrigin;
				const posted = st.lastPostedMouseMsg;
				const dispatched = st.lastDispatchedMouseMsg;
				const guestClientX =
					posted && posted.hwnd === 0x10078
						? (posted.clientX ?? posted.x)
						: st.cursorX - origin.clientOriginX;
				const guestClientY =
					posted && posted.hwnd === 0x10078
						? (posted.clientY ?? posted.y)
						: st.cursorY - origin.clientOriginY;
				const dx = guestClientX - probe.x;
				const dy = guestClientY - probe.y;
				const ok = Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && posted?.hwnd === 0x10078;
				if (!ok) allDeltasWithin1Px = false;
				deltaTable.push({
					probe: probe.name,
					expectedClient: { x: probe.x, y: probe.y },
					dispatchedPage: { x: pageX, y: pageY },
					guestReportedClient: { x: guestClientX, y: guestClientY },
					postedHwnd: posted ? '0x' + posted.hwnd.toString(16) : null,
					dispatchedHwnd: dispatched ? '0x' + dispatched.hwnd.toString(16) : null,
					dx,
					dy,
					pass: ok,
				});
			}

			// Capture pre-click state on 0x10078
			const preClick = await page.eval(`(() => {
				const d = window.__RBX_STUDIO_RUNTIME__;
				const c =
					document.querySelector('.w32-window[data-hwnd="65656"] canvas.w32-gdi-canvas') ||
					document.querySelector('.w32-window[data-hwnd="0x10078"] canvas.w32-gdi-canvas');
				let hash = 0;
				if (c && c.width > 0 && c.height > 0) {
					const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
					let h = 2166136261;
					for (let i = 0; i < data.length; i += 64) {
						h ^= (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
						h = Math.imul(h, 16777619) >>> 0;
					}
					hash = h;
				}
				return {
					hash,
					shellExec: d.lastShellExecute,
					oauth: d.lastOAuthDelivery,
					guestLogCount: d.guestLogs.length,
					instructions: d.instructions,
				};
			})()`);

			const btnPageX = Math.round(cr.left + CONFIG.loginClick.x);
			const btnPageY = Math.round(cr.top + CONFIG.loginClick.y);
			await page.mouse('mouseMoved', btnPageX, btnPageY, 'none', 0);
			await sleep(60);
			await page.mouse('mousePressed', btnPageX, btnPageY, 'left', 1);
			await sleep(80);
			await page.mouse('mouseReleased', btnPageX, btnPageY, 'left', 1);

			const clickState = await page.eval(`window.__RBX_STUDIO_RUNTIME__.getGuestInputState()`);

			// Wait up to 25s for real guest reaction (ShellExecute, OAuth delivery, token exchange, userid match, PluginPermissions)
			let postClick = null;
			for (let i = 0; i < 50; i++) {
				await sleep(500);
				postClick = await page.eval(`(() => {
					const d = window.__RBX_STUDIO_RUNTIME__;
					const w =
						document.querySelector('.w32-window[data-hwnd="65656"]') ||
						document.querySelector('.w32-window[data-hwnd="0x10078"]');
					const c = w?.querySelector('canvas.w32-gdi-canvas');
					let hash = 0;
					if (c && c.width > 0 && c.height > 0) {
						const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
						let h = 2166136261;
						for (let i = 0; i < data.length; i += 64) {
							h ^= (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
							h = Math.imul(h, 16777619) >>> 0;
						}
						hash = h;
					}
					const authLogs = (d.guestLogs || []).filter((l) =>
						/external login code|Logged in User GUID|Authenticated\s*:\s*YES|Verify user id|oauth|token|PluginPermissionsFetcher|GroupGamesGroupModel|UserDataStoreService/i.test(l),
					);
					return {
						hash,
						popupPresent: Boolean(w),
						shellExec: d.lastShellExecute,
						oauth: d.lastOAuthDelivery,
						authLogs,
						guestLogCount: d.guestLogs.length,
						instructions: d.instructions,
					};
				})()`);
				const sawAuthYes = postClick.authLogs.some((l) => /Authenticated\s*:\s*YES/i.test(l));
				const sawPluginPerm = postClick.authLogs.some((l) => /PluginPermissionsFetcher/i.test(l));
				if (sawAuthYes && sawPluginPerm) {
					break;
				}
			}

			const shellTriggered = Boolean(
				postClick?.shellExec && /oauth\/v1\/authorize/i.test(postClick.shellExec.file || ''),
			);
			const oauthDelivered = Boolean(postClick?.oauth?.delivered);
			const visualChanged = Boolean(
				postClick && (!postClick.popupPresent || postClick.hash !== preClick.hash),
			);
			const reactionOccurred = shellTriggered || oauthDelivered || visualChanged;
			clickReaction = {
				clickClient: CONFIG.loginClick,
				clickPage: { x: btnPageX, y: btnPageY },
				guestLastPostedMsg: clickState?.lastPostedMouseMsg || null,
				shellTriggered,
				oauthDelivered,
				visualChanged,
				shellExec: postClick?.shellExec || null,
				oauth: postClick?.oauth || null,
				authLogs: postClick?.authLogs || [],
			};
			liveOAuthInfo = clickReaction;
			mouseMappingOk = allDeltasWithin1Px && reactionOccurred;
			if (!mouseMappingOk) {
				mouseDiag = !allDeltasWithin1Px
					? `Mouse delta exceeded 1px on 0x10078: ${JSON.stringify(deltaTable.filter((d) => !d.pass))}`
					: `Click at (${CONFIG.loginClick.x},${CONFIG.loginClick.y}) produced no visible or OAuth guest reaction (shellTriggered=${shellTriggered}, oauthDelivered=${oauthDelivered}, visualChanged=${visualChanged})`;
			}
		}

		recordCheck(
			'live_mouse_mapping_and_login_button_reaction',
			mouseMappingOk,
			{
				viewport: mouseVp.label,
				loginWindow0x10078: loginWinInfo,
				deltaTable,
				clickReaction,
			},
			{
				maxDeltaPx: 1,
				targetHwnd: '0x10078',
				buttonReactionRequired: true,
			},
			mouseDiag,
		);

		// Check 5b: live_paint_and_insn_rate (catches fb=1 paint starvation and 0.25M insns/sec idle stall)
		const finalDiag = await page.eval(`(() => {
			const d = window.__RBX_STUDIO_RUNTIME__;
			const iframes = [...document.querySelectorAll('.w32-window iframe, [data-hwnd="65660"] iframe, [data-hwnd="0x1007c"] iframe')].map((f) => {
				const r = f.getBoundingClientRect();
				return { src: f.src || '', parentHwnd: f.closest('[data-hwnd]')?.dataset?.hwnd || null, w: Math.round(r.width), h: Math.round(r.height) };
			});
			return {
				fbUpdates: d?.framebufferUpdates || 0,
				instructions: d?.instructions || 0,
				guestLogs: d?.guestLogs || [],
				iframes,
			};
		})()`).catch(() => ({ fbUpdates: 0, instructions: 0, guestLogs: [], iframes: [] }));
		liveMeta.webView2Iframes = finalDiag.iframes || [];
		liveMeta.fbUpdatesTotal = finalDiag.fbUpdates || 0;
		const totalElapsedSec = Math.max(0.001, (Date.now() - tNav0) / 1000);
		liveMeta.insnRatePerSec = Math.round((finalDiag.instructions || 0) / totalElapsedSec);
		const anyResizePainted = liveMeta.resizeFbDeltas.some((r) => r.fbDelta > 0);
		const paintAndRateOk = Boolean(
			liveMeta.fbUpdatesTotal >= 3 &&
				anyResizePainted &&
				liveMeta.insnRatePerSec >= 300_000,
		);
		recordCheck(
			'live_paint_and_insn_rate',
			paintAndRateOk,
			{
				fbUpdatesTotal: liveMeta.fbUpdatesTotal,
				resizeFbDeltas: liveMeta.resizeFbDeltas,
				totalInstructions: finalDiag.instructions || 0,
				insnRatePerSec: liveMeta.insnRatePerSec,
				webView2Iframes: liveMeta.webView2Iframes,
			},
			{
				fbUpdatesTotalMin: 3,
				resizeFbDeltaGt0: true,
				insnRatePerSecMin: 300_000,
			},
			paintAndRateOk
				? null
				: `Paint starvation or idle stall detected: fbUpdatesTotal=${liveMeta.fbUpdatesTotal}, anyResizePainted=${anyResizePainted}, insnRatePerSec=${liveMeta.insnRatePerSec}`,
		);

		liveMeta.liveConsoleVerbatim = page.console.slice();
		liveMeta.guestLogsVerbatim = (finalDiag.guestLogs || []).slice();
		liveMeta.cloudHttpFindings = [...page.console, ...(finalDiag.guestLogs || [])].filter((l) =>
			/UserDataStoreService|GroupGamesGroupModel|PluginPermissionsFetcher|HttpService|ScriptInjection/i.test(l),
		);
		liveMeta.runtimeJsEtagAfter = await fetchRuntimeEtag();
		liveMeta.finishedAt = new Date().toISOString();
		liveMeta.straddledDeploy = Boolean(
			liveMeta.runtimeJsEtagBefore &&
				liveMeta.runtimeJsEtagAfter &&
				liveMeta.runtimeJsEtagBefore !== liveMeta.runtimeJsEtagAfter,
		);
	} finally {
		await page.close().catch(() => {});
		await browser.close();
	}

	return { liveOAuthInfo, liveMeta };
}

// ---------------------------------------------------------------------------
// Phase B: Real RobloxStudioBeta.exe guest lifecycle checks via X86HleKernel
// ---------------------------------------------------------------------------
async function runGuestChecks(liveOAuthInfo) {
	if (!fs.existsSync(CONFIG.authSnapshotPath)) {
		recordCheck(
			'guest_auth_session_verified',
			false,
			{ authSnapshotPath: CONFIG.authSnapshotPath, exists: false },
			{ exists: true },
			`Missing cached authenticated snapshot at ${CONFIG.authSnapshotPath}`,
		);
		return;
	}

	const { NtKernel } = await import('../src/nt/ntoskrnl.ts');
	const { X86HleKernel } = await import('../src/nt/x86hle/runner.ts');
	const { createDefaultWinNetTransport } = await import('../src/nt/x86hle/winNet.ts');
	const { decodeHleSnapshot, restoreX86HleSnapshot } = await import('../src/nt/x86hle/hleSnapshot.ts');
	const { discoverMountedStudioPlugins } = await import('../src/nt/x86hle/robloxStudioPlugins.ts');

	const snapBytes = fs.readFileSync(CONFIG.authSnapshotPath);
	const snap = decodeHleSnapshot(new Uint8Array(snapBytes.buffer, snapBytes.byteOffset, snapBytes.byteLength));
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const studioRootPosix = nt.objectManager.windowsToPosix('C:\\RobloxStudio').replace(/\/+$/, '');
	await mountStageDir(nt, studioRootPosix, CONFIG.stageDir);

	const mountedPlugins = await discoverMountedStudioPlugins(nt.fs, studioRootPosix);

	const dbgLines = [];
	const openedPluginFiles = new Set();
	const qtDialogEvents = [];
	const fileHits = [];
	const outboundRequests = [];
	let mainNonWhite = 0;
	let guestFbUpdates = 0;
	let loopErr = null;

	const { rewriteWinNetHost, rewriteWinNetUrl } = await import('../src/nt/x86hle/winNet.ts');
	const baseNet = createDefaultWinNetTransport();
	const tracedNet = {
		async fetch(url, init) {
			const rewritten = rewriteWinNetUrl(url);
			const rec = { kind: 'fetch', method: init?.method || 'GET', original: url, rewritten, status: null };
			outboundRequests.push(rec);
			try {
				const res = await baseNet.fetch(url, init);
				rec.status = res.status;
				return res;
			} catch (err) {
				rec.error = err?.message || String(err);
				throw err;
			}
		},
		openStream: baseNet.openStream
			? (host, port, kind) => {
					const rewritten = rewriteWinNetHost(host);
					outboundRequests.push({ kind: `stream:${kind}`, original: `${host}:${port}`, rewritten: `${rewritten}:${port}` });
					return baseNet.openStream(host, port, kind);
				}
			: undefined,
	};

	const k = new X86HleKernel({
		kernel: nt,
		jitTiering: CONFIG.jitTiering,
		memoryMb: 256,
		maxMemoryMb: 1024,
		netTransport: tracedNet,
		callbacks: {
			onFramebufferUpdate(hwnd, _width, _height, rgba) {
				guestFbUpdates++;
				if (hwnd === 0x10024) {
					mainNonWhite = countNonWhite(rgba);
				}
			},
			onMessageBox: () => 1,
		},
	});
	restoreX86HleSnapshot(k, snap, { queueActivation: true, emitCallbacks: false });

	const origDispatch = k.win32.dispatch.bind(k.win32);
	k.win32.dispatch = async function (cpu, thunkAddr) {
		const entry = k.imports.resolve(thunkAddr);
		if (entry) {
			const fn = entry.funcName;
			if (fn === 'OutputDebugStringA' || fn === 'OutputDebugStringW') {
				const a0 = k.mem.readU32(cpu.regs[4] + 4);
				if (a0) {
					const s = (fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0)).trim();
					if (s) dbgLines.push(s);
				}
			} else if (fn === 'CreateFileW' || fn === 'CreateFileA') {
				const a0 = k.mem.readU32(cpu.regs[4] + 4);
				if (a0) {
					const p = fn.endsWith('W') ? k.mem.readWString(a0) : k.mem.readCString(a0);
					if (p && /\.rbxm(x)?$/i.test(p) && /plugin/i.test(p)) {
						openedPluginFiles.add(p.replace(/\//g, '\\'));
					}
					if (p && /\.rbxl(x)?$/i.test(p)) {
						fileHits.push(p.replace(/\//g, '\\'));
					}
				}
			}
		}
		return origDispatch(cpu, thunkAddr);
	};

	const loop = k.stepLoop({
		maxInstructionsPerFrame: 2_000_000,
		maxWallMs: 250,
		frameIntervalMs: 1,
		onError: (e) => {
			loopErr = String(e);
		},
	});

	const click = async (hwnd, x, y) => {
		k.injectMouseEvent(hwnd, 'move', x, y, 0);
		k.injectMouseEvent(hwnd, 'ldown', x, y, 1);
		await sleep(80);
		k.injectMouseEvent(hwnd, 'lup', x, y, 0);
	};
	const typeStr = async (hwnd, str) => {
		for (const ch of str) {
			k.injectKeyEvent(hwnd, 'char', ch.charCodeAt(0), 0);
			await sleep(20);
		}
	};

	const openFileViaQtDialog = async (winPathForwardSlash) => {
		let filePopup = null;
		for (let attempt = 0; attempt < 3 && !filePopup; attempt++) {
			await click(0x10024, 22, 13);
			for (let i = 0; i < 20; i++) {
				await sleep(300);
				filePopup = k.getWindowTreeSnapshot().windows.find((w) => w.visible && w.className.includes('Popup'));
				if (filePopup) break;
			}
		}
		if (!filePopup) return { ok: false, reason: 'FILE popup did not open' };
		await sleep(600);
		await click(filePopup.hwnd, 100, 68);

		let dlg = null;
		for (let i = 0; i < 60; i++) {
			await sleep(300);
			dlg = k.getWindowTreeSnapshot().windows.find((w) => w.visible && /Open Roblox File/i.test(w.text));
			if (dlg) break;
		}
		if (!dlg) return { ok: false, reason: 'Qt QFileDialog "Open Roblox File" did not appear' };
		qtDialogEvents.push({ hwnd: '0x' + dlg.hwnd.toString(16), text: dlg.text, path: winPathForwardSlash });
		await sleep(600);
		await click(dlg.hwnd, 250, 358);
		await sleep(300);
		await typeStr(dlg.hwnd, winPathForwardSlash);
		await sleep(400);
		await click(dlg.hwnd, 590, 358);
		await sleep(400);
		if (k.getWindowTreeSnapshot().windows.some((w) => w.hwnd === dlg.hwnd && w.visible)) {
			k.injectKeyEvent(dlg.hwnd, 'down', 0x0d, 0);
			await sleep(60);
			k.injectKeyEvent(dlg.hwnd, 'up', 0x0d, 0);
		}
		return { ok: true, hwnd: '0x' + dlg.hwnd.toString(16), title: dlg.text };
	};

	const tGuest0 = Date.now();
	try {
		await sleep(1000);

		// Check 6: guest_auth_session_verified
		const initTree = flattenWindowTree(k.getWindowTreeSnapshot().windows);
		const win24Init = initTree.find((w) => w.hwnd === 0x10024);
		const win78Init = initTree.find((w) => w.hwnd === 0x10078);
		const fb24Init = k.getWindowFramebuffer(0x10024);
		const initNonWhite = fb24Init ? countNonWhite(fb24Init.rgba) : mainNonWhite;
		const authSnapOk = Boolean(
			win24Init &&
				win24Init.visible &&
				(!win78Init || !win78Init.visible) &&
				initNonWhite > 500,
		);
		const liveOAuthOk = Boolean(liveOAuthInfo?.oauthDelivered || liveOAuthInfo?.shellTriggered);
		const authOk = authSnapOk && (CONFIG.skipLive || liveOAuthOk);
		recordCheck(
			'guest_auth_session_verified',
			authOk,
			{
				authSnapshotPath: CONFIG.authSnapshotPath,
				mainWindowVisible: Boolean(win24Init?.visible),
				loginPopupVisible: Boolean(win78Init?.visible),
				mainWindowNonWhite: initNonWhite,
				liveOAuthTriggered: Boolean(liveOAuthInfo?.shellTriggered),
				liveOAuthDelivered: Boolean(liveOAuthInfo?.oauthDelivered),
				liveAuthLogs: liveOAuthInfo?.authLogs || [],
			},
			{
				mainWindowVisible: true,
				loginPopupVisible: false,
				mainWindowNonWhiteGt: 500,
				liveOAuthOrCachedAuthReady: true,
			},
			authOk
				? null
				: `Auth verification failed: authSnapOk=${authSnapOk} (mainVisible=${win24Init?.visible}, loginPopupVisible=${win78Init?.visible}, nw=${initNonWhite}), liveOAuthOk=${liveOAuthOk}`,
		);

		// Check 7: guest_xml_place_open_baseplate
		const baseMark = dbgLines.length;
		const openBaseRes = await openFileViaQtDialog('C:/RobloxStudio/Places/baseplate.rbxlx');
		let baseplateTitle = '';
		let sawTabWidgets = false;
		if (openBaseRes.ok) {
			for (let i = 0; i < 14; i++) {
				await sleep(2000);
				const wins = k.getWindowTreeSnapshot().windows;
				const mainWin = wins.find((w) => w.hwnd === 0x10024);
				baseplateTitle = mainWin?.text || '';
				const newLogs = dbgLines.slice(baseMark);
				sawTabWidgets = newLogs.some((l) => /showTabWidgets/i.test(l));
				if (/baseplate\.rbxlx\s*-\s*Roblox Studio$/i.test(baseplateTitle) && sawTabWidgets && mainNonWhite > 5000) {
					await sleep(1500);
					break;
				}
				if (loopErr) break;
			}
		}

		const baseTreeRaw = k.getWindowTreeSnapshot().windows;
		const baseFlat = flattenWindowTree(baseTreeRaw);
		const mainWinBase = baseTreeRaw.find((w) => w.hwnd === 0x10024);
		const compBase = mainWinBase ? compositeWindowTree(k, mainWinBase) : null;
		if (compBase) {
			fs.writeFileSync(
				path.join(CONFIG.outDir, 'guest-baseplate-open.png'),
				encodeRgbaPng(compBase.width, compBase.height, compBase.rgba),
			);
		}
		const docWin60 = baseFlat.find((w) => w.hwnd === 0x10060) || null;
		const fb60 = k.getWindowFramebuffer(0x10060);
		const viewportOwnPixels = fb60
			? inspectRegionPixels(fb60.width, fb60.height, fb60.rgba, { x: 0, y: 0, w: fb60.width, h: fb60.height })
			: null;
		const viewportCompPixels =
			compBase && docWin60
				? inspectRegionPixels(compBase.width, compBase.height, compBase.rgba, docWin60.absRect)
				: null;
		const viewportPainted = Boolean(
			(viewportOwnPixels && viewportOwnPixels.nonWhite > 100 && viewportOwnPixels.uniqueColors >= 2) ||
				(viewportCompPixels && viewportCompPixels.nonWhite > 100 && viewportCompPixels.uniqueColors >= 2),
		);
		const titleMatches = /baseplate\.rbxlx\s*-\s*Roblox Studio$/i.test(baseplateTitle);
		const baseplateOk = Boolean(openBaseRes.ok && titleMatches && sawTabWidgets && viewportPainted);

		recordCheck(
			'guest_xml_place_open_baseplate',
			baseplateOk,
			{
				qtDialog: openBaseRes,
				title: baseplateTitle,
				sawTabWidgets,
				docWin0x10060: docWin60,
				viewportOwnPixels,
				viewportCompPixels,
				screenshot: compBase ? path.join(CONFIG.outDir, 'guest-baseplate-open.png') : null,
				loopErr,
			},
			{
				title: 'C:\\robloxstudio\\places\\baseplate.rbxlx - Roblox Studio',
				sawTabWidgets: true,
				viewportPainted: true,
			},
			baseplateOk
				? null
				: `XML place open check failed: openDialog=${openBaseRes.ok ? 'ok' : openBaseRes.reason}, title="${baseplateTitle}", sawTabWidgets=${sawTabWidgets}, viewportPainted=${viewportPainted} (own=${JSON.stringify(viewportOwnPixels)}, comp=${JSON.stringify(viewportCompPixels)})`,
		);

		// Check 8: guest_ribbon_and_document_geometry
		let ribbonOk = false;
		let ribbonMeasured = null;
		let ribbonDiag = null;
		if (compBase && docWin60) {
			const docTopY = docWin60.absRect.y;
			const docH = docWin60.absRect.h;
			const tabStripPixels = inspectRegionPixels(compBase.width, compBase.height, compBase.rgba, {
				x: 0,
				y: 0,
				w: compBase.width,
				h: 26,
			});
			const ribbonBodyPixels = inspectRegionPixels(compBase.width, compBase.height, compBase.rgba, {
				x: 0,
				y: 26,
				w: compBase.width,
				h: 94,
			});
			// Measure separator row at y=120 vs y=119
			const avgRowLuma = (rowY) => {
				if (rowY < 0 || rowY >= compBase.height) return -1;
				let sum = 0;
				let cnt = 0;
				for (let x = 20; x < compBase.width - 20; x += 4) {
					const i = (rowY * compBase.width + x) * 4;
					sum += (compBase.rgba[i] + compBase.rgba[i + 1] + compBase.rgba[i + 2]) / 3;
					cnt++;
				}
				return cnt > 0 ? Number((sum / cnt).toFixed(1)) : -1;
			};
			const luma119 = avgRowLuma(119);
			const luma120 = avgRowLuma(120);
			const docHeightValid = docH === 555 || docH === 533;
			const docTopValid = docTopY === 121;
			const ribbonPainted = tabStripPixels.nonWhite > 50 && ribbonBodyPixels.nonWhite > 200;
			ribbonOk = docTopValid && docHeightValid && ribbonPainted;
			ribbonMeasured = {
				docTopY,
				docHeight: docH,
				expectedRibbonTotal: 120,
				tabStripBand: { y0: 0, y1: 25, h: 26, ...tabStripPixels },
				ribbonBodyBand: { y0: 26, y1: 119, h: 94, ...ribbonBodyPixels },
				separatorRowY: 120,
				lumaRow119: luma119,
				lumaRow120: luma120,
				mainFbSize: { w: compBase.width, h: compBase.height },
			};
			if (!ribbonOk) {
				ribbonDiag = `Ribbon/document geometry mismatch: 0x10060 y=${docTopY} (expected 121), h=${docH} (expected 555 or 533), ribbonPainted=${ribbonPainted}`;
			}
		} else {
			ribbonDiag = `Cannot measure ribbon/document geometry: compBase=${Boolean(compBase)}, docWin0x10060=${Boolean(docWin60)}`;
		}
		recordCheck(
			'guest_ribbon_and_document_geometry',
			ribbonOk,
			ribbonMeasured,
			{
				ribbonTotalPx: 120,
				tabStripPx: 26,
				ribbonBodyPx: 94,
				separatorY: 120,
				docStartY: 121,
				docHeightPx: [555, 533],
			},
			ribbonDiag,
		);

		// Check 9: guest_plugin_load_count
		const pluginLogLines = dbgLines.filter((l) => /BuiltInPlugins|BuiltInStandalonePlugins|Loading plugin|Loaded plugin|\.rbxm/i.test(l));
		const guestOpenedPlugins = [...openedPluginFiles];
		const pluginLoadCount = guestOpenedPlugins.length;
		const pluginOk = pluginLoadCount > 0;
		recordCheck(
			'guest_plugin_load_count',
			pluginOk,
			{
				mountedBuiltInCount: mountedPlugins.builtInPlugins.length,
				mountedStandaloneCount: mountedPlugins.standalonePlugins.length,
				guestOpenedPluginCount: pluginLoadCount,
				guestOpenedPlugins: guestOpenedPlugins.slice(0, 20),
				pluginLogLines: pluginLogLines.slice(0, 15),
			},
			{ guestOpenedPluginCountGt: 0 },
			pluginOk
				? null
				: `Guest opened 0 plugin .rbxm/.rbxmx files (mounted on VFS: builtIn=${mountedPlugins.builtInPlugins.length}, standalone=${mountedPlugins.standalonePlugins.length}). Note: auth-ready.hle1 was baked before plugin loader fix or plugin scan did not run on place open.`,
		);

		// Check 10: guest_explorer_and_properties_docks
		const findDockWindows = (flat) => {
			const explorer = flat.find((w) => w.visible && /\bexplorer\b/i.test(w.text));
			const properties = flat.find((w) => w.visible && /\bproperties\b/i.test(w.text));
			return { explorer, properties };
		};
		let docks = findDockWindows(baseFlat);
		if (!docks.explorer || !docks.properties) {
			// Click VIEW tab and toggle Explorer + Properties
			await click(0x10024, CONFIG.viewTab.x, CONFIG.viewTab.y);
			await sleep(1200);
			if (!docks.explorer) {
				await click(0x10024, CONFIG.explorerBtn.x, CONFIG.explorerBtn.y);
				await sleep(2500);
			}
			if (!docks.properties) {
				await click(0x10024, CONFIG.propertiesBtn.x, CONFIG.propertiesBtn.y);
				await sleep(2500);
			}
		}
		const dockTreeRaw = k.getWindowTreeSnapshot().windows;
		const dockFlat = flattenWindowTree(dockTreeRaw);
		docks = findDockWindows(dockFlat);
		const mainWinDocks = dockTreeRaw.find((w) => w.hwnd === 0x10024);
		const compDocks = mainWinDocks ? compositeWindowTree(k, mainWinDocks) : null;
		if (compDocks) {
			fs.writeFileSync(
				path.join(CONFIG.outDir, 'guest-docks.png'),
				encodeRgbaPng(compDocks.width, compDocks.height, compDocks.rgba),
			);
		}
		const inspectDock = (dockWin) => {
			if (!dockWin) return null;
			const fb = k.getWindowFramebuffer(dockWin.hwnd);
			const own = fb ? inspectRegionPixels(fb.width, fb.height, fb.rgba, { x: 0, y: 0, w: fb.width, h: fb.height }) : null;
			const comp = compDocks
				? inspectRegionPixels(compDocks.width, compDocks.height, compDocks.rgba, dockWin.absRect)
				: null;
			const hasContent = Boolean(
				(own && own.nonWhite > 50 && own.uniqueColors >= 2) ||
					(comp && comp.nonWhite > 50 && comp.uniqueColors >= 2),
			);
			return { hwnd: dockWin.hwndHex, text: dockWin.text, rect: dockWin.absRect, own, comp, hasContent };
		};
		const explorerInfo = inspectDock(docks.explorer);
		const propertiesInfo = inspectDock(docks.properties);
		const docksOk = Boolean(explorerInfo?.hasContent && propertiesInfo?.hasContent);
		recordCheck(
			'guest_explorer_and_properties_docks',
			docksOk,
			{
				explorer: explorerInfo,
				properties: propertiesInfo,
				visibleTitledWindows: dockFlat
					.filter((w) => w.visible && w.text)
					.map((w) => ({ hwnd: w.hwndHex, text: w.text, rect: w.absRect })),
				screenshot: compDocks ? path.join(CONFIG.outDir, 'guest-docks.png') : null,
			},
			{
				explorerVisibleWithContent: true,
				propertiesVisibleWithContent: true,
			},
			docksOk
				? null
				: `Explorer/Properties dock check failed: explorer=${explorerInfo ? `visible,hasContent=${explorerInfo.hasContent}` : 'not visible'}, properties=${propertiesInfo ? `visible,hasContent=${propertiesInfo.hasContent}` : 'not visible'}`,
		);

		// Check 11: guest_crossroads_rbxl_documented_modal
		const crossMark = dbgLines.length;
		const openCrossRes = await openFileViaQtDialog('C:/RobloxStudio/Places/Crossroads.rbxl');
		let errDlg = null;
		if (openCrossRes.ok) {
			for (let i = 0; i < 18; i++) {
				await sleep(2000);
				const wins = k.getWindowTreeSnapshot().windows;
				errDlg = wins.find((w) => w.visible && /Cannot load published place|Cannot load/i.test(w.text));
				if (errDlg) break;
				if (loopErr) break;
			}
		}
		await sleep(600);
		if (errDlg) {
			const fb = k.getWindowFramebuffer(errDlg.hwnd);
			if (fb && fb.width > 0) {
				fs.writeFileSync(
					path.join(CONFIG.outDir, 'guest-crossroads-modal.png'),
					encodeRgbaPng(fb.width, fb.height, fb.rgba),
				);
			}
			// Dismiss modal and verify doc closes + Start Page returns
			await click(errDlg.hwnd, 385, 310);
			await sleep(800);
			if (k.getWindowTreeSnapshot().windows.some((w) => w.hwnd === errDlg.hwnd && w.visible)) {
				k.injectKeyEvent(errDlg.hwnd, 'down', 0x0d, 0);
				await sleep(60);
				k.injectKeyEvent(errDlg.hwnd, 'up', 0x0d, 0);
			}
			await sleep(2500);
		}
		const crossLogs = dbgLines.slice(crossMark);
		const sawOpenSuccess = crossLogs.some((l) => /Open Success/i.test(l));
		const sawCustomPhysicalException = crossLogs.some(
			(l) => /DEPRECATED_onDataModelLoadException/i.test(l) && /CustomPhysicalProperties/i.test(l),
		);
		const sawIncidentId = crossLogs.some((l) => /80011219702535700/.test(l));
		const sawModalTitle = Boolean(errDlg && /Cannot load published place/i.test(errDlg.text));
		const postDismissWins = k.getWindowTreeSnapshot().windows;
		const modalDismissed = Boolean(errDlg && !postDismissWins.some((w) => w.hwnd === errDlg.hwnd && w.visible));
		const returnedToStartPage =
			crossLogs.some((l) => /showNativeStartPageWidgets|forceDocClose/i.test(l)) ||
			postDismissWins.some((w) => w.hwnd === 0x10074 && w.visible);

		const crossroadsOk = Boolean(
			openCrossRes.ok &&
				sawOpenSuccess &&
				sawCustomPhysicalException &&
				sawModalTitle &&
				modalDismissed &&
				returnedToStartPage,
		);
		recordCheck(
			'guest_crossroads_rbxl_documented_modal',
			crossroadsOk,
			{
				qtDialog: openCrossRes,
				sawOpenSuccess,
				sawCustomPhysicalException,
				sawIncidentId,
				modal: errDlg ? { hwnd: '0x' + errDlg.hwnd.toString(16), text: errDlg.text } : null,
				modalDismissed,
				returnedToStartPage,
				keyLogs: crossLogs
					.filter((l) =>
						/Open Success|DEPRECATED_onDataModelLoadException|CustomPhysicalProperties|80011219702535700|Cannot load|forceDocClose|showNativeStartPageWidgets/i.test(
							l,
						),
					)
					.slice(0, 20),
				loopErr,
			},
			{
				sawOpenSuccess: true,
				sawCustomPhysicalException: true,
				modalTitle: 'Cannot load published place',
				modalDismissed: true,
				returnedToStartPage: true,
			},
			crossroadsOk
				? null
				: `Crossroads modal flow incomplete: openDialog=${openCrossRes.ok}, sawOpenSuccess=${sawOpenSuccess}, sawCustomPhysicalException=${sawCustomPhysicalException}, sawModalTitle=${sawModalTitle}, modalDismissed=${modalDismissed}, returnedToStartPage=${returnedToStartPage}`,
		);
		const guestElapsedSec = Math.max(0.001, (Date.now() - tGuest0) / 1000);
		const guestInsnRate = Math.round(k.cpu.instructionCount / guestElapsedSec);
		const guestPaintOk = guestFbUpdates >= 2 && guestInsnRate >= 300_000;
		recordCheck(
			'guest_paint_and_insn_rate',
			guestPaintOk,
			{
				jitTiering: CONFIG.jitTiering,
				fbUpdates: guestFbUpdates,
				instructions: k.cpu.instructionCount,
				elapsedSec: Number(guestElapsedSec.toFixed(2)),
				insnRatePerSec: guestInsnRate,
			},
			{
				fbUpdatesMin: 2,
				insnRatePerSecMin: 300_000,
			},
			guestPaintOk
				? null
				: `Guest paint starvation or idle stall: fbUpdates=${guestFbUpdates}, insnRatePerSec=${guestInsnRate}`,
		);

		return {
			jitTiering: CONFIG.jitTiering,
			fbUpdates: guestFbUpdates,
			instructions: k.cpu.instructionCount,
			insnRatePerSec: guestInsnRate,
			qFileDialogTelemetry: {
				dlgOpenCount: qtDialogEvents.length,
				qtDialogEvents,
				fileHitsCount: fileHits.length,
				fileHits: fileHits.slice(0, 30),
			},
			outboundRequests: outboundRequests.slice(0, 60),
			cloudHttpFindings: dbgLines.filter((l) =>
				/UserDataStoreService|GroupGamesGroupModel|PluginPermissionsFetcher|HttpService|ScriptInjection/i.test(l),
			),
			guestConsoleVerbatim: dbgLines.slice(-120),
		};
	} finally {
		loop.stop();
	}
}

function getPeakRssMB() {
	try {
		const status = fs.readFileSync('/proc/self/status', 'utf8');
		const m = status.match(/^VmHWM:\s+(\d+)\s+kB$/m);
		if (m) return Math.round(Number(m[1]) / 1024);
	} catch {
		// fallback below
	}
	return Math.round(process.memoryUsage().rss / 1048576);
}

async function main() {
	const t0 = Date.now();
	fs.mkdirSync(CONFIG.outDir, { recursive: true });
	fs.mkdirSync(path.dirname(CONFIG.reportPath), { recursive: true });

	let liveOAuthInfo = null;
	let liveMeta = null;
	if (!CONFIG.skipLive) {
		try {
			const res = await runLiveChecks();
			liveOAuthInfo = res?.liveOAuthInfo || null;
			liveMeta = res?.liveMeta || null;
		} catch (err) {
			recordCheck(
				'live_suite_fatal',
				false,
				{ error: String(err?.stack || err) },
				{ noFatalError: true },
				`Live Chrome suite threw unhandled error: ${err?.message || err}`,
			);
		}
	}

	let guestMeta = null;
	if (!CONFIG.skipGuest) {
		try {
			guestMeta = await runGuestChecks(liveOAuthInfo);
		} catch (err) {
			recordCheck(
				'guest_suite_fatal',
				false,
				{ error: String(err?.stack || err) },
				{ noFatalError: true },
				`Guest X86HleKernel suite threw unhandled error: ${err?.message || err}`,
			);
		}
	}

	const runtimeMs = Date.now() - t0;
	const passed = checks.filter((c) => c.pass).length;
	const failed = checks.filter((c) => !c.pass).length;
	const peakRssMB = getPeakRssMB();

	const report = {
		timestamp: new Date().toISOString(),
		command: process.argv.join(' '),
		config: {
			url: CONFIG.url,
			viewports: CONFIG.viewports.map((v) => v.label),
			authSnapshotPath: CONFIG.authSnapshotPath,
			stageDir: CONFIG.stageDir,
			jitTiering: CONFIG.jitTiering,
			loginClick: CONFIG.loginClick,
			mouseProbes: CONFIG.mouseProbes,
		},
		summary: {
			total: checks.length,
			passed,
			failed,
			runtimeMs,
			peakRssMB,
		},
		liveMeta,
		guestMeta,
		checks,
	};

	fs.writeFileSync(CONFIG.reportPath, JSON.stringify(report, null, 2) + '\n');
	console.log(`\n=== STUDIO E2E SMOKE SUMMARY ===`);
	console.log(`passed=${passed} failed=${failed} total=${checks.length} runtimeMs=${runtimeMs} peakRssMB=${peakRssMB}`);
	console.log(`report=${CONFIG.reportPath}`);
	if (failed > 0) {
		console.log('failing checks:');
		for (const c of checks.filter((x) => !x.pass)) {
			console.log(`  - ${c.name}: ${c.diagnosis || 'failed'}`);
		}
	}
	process.exit(failed === 0 && checks.length > 0 ? 0 : 1);
}

main().catch((err) => {
	console.error('FATAL:', err);
	process.exit(1);
});
