#!/usr/bin/env node
// Authenticates real Roblox Studio in headless Chrome via the real OAuth named-pipe
// flow, waits for the authenticated Start Page to render, opens Crossroads.rbxl /
// drives workspace surfaces, and captures screenshots + exact pixel measurements.
//
// Usage: VIBEOS_CHROME=/opt/google/chrome/chrome /home/dev/.local/opt/node/bin/node tooling/studio-authenticated-capture.mjs [--out=.studio-verify]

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
};

function argValue(name, fallback) {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
}

const ROOT = resolve(argValue('root', new URL('..', import.meta.url).pathname));
const DIST = join(ROOT, 'dist');
const STAGE = '/home/dev/.cache/vibeos-roblox-studio/stage';
const OUT_DIR = resolve(argValue('out', join(ROOT, '.studio-verify')));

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
				const m = rel.match(/^\/native\/v\/[^/]+\/(.+)$/);
				if (m) {
					const fallback = normalize(join(DIST, 'native', 'session', m[1]));
					if (fallback.startsWith(DIST) && existsSync(fallback)) path = fallback;
				}
			}
			if (!existsSync(path) && rel.startsWith('/roblox-studio/')) {
				const sub = rel.slice('/roblox-studio/'.length);
				if (sub === 'manifest.json') {
					const mf = join(DIST, 'app-bundles', 'roblox-studio', 'manifest.json');
					if (existsSync(mf)) path = mf;
				} else {
					const staged = normalize(join(STAGE, sub));
					if (staged.startsWith(STAGE) && existsSync(staged)) path = staged;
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
	return { server, port: server.address().port };
}

const PROBE = `(() => {
	const windows = [...document.querySelectorAll('.w32-window')].map((el) => {
		const r = el.getBoundingClientRect();
		const canvases = [...el.querySelectorAll('canvas.w32-gdi-canvas, canvas.w32-child-canvas')].map((c) => {
			const cr = c.getBoundingClientRect();
			let hash = 0;
			let nonWhite = 0;
			if (c.width > 0 && c.height > 0 && cr.width > 0 && cr.height > 0) {
				const ctx = c.getContext('2d');
				if (ctx) {
					const d = ctx.getImageData(0, 0, c.width, c.height).data;
					let h = 2166136261;
					for (let i = 0; i < d.length; i += 64) {
						if (d[i + 3] === 0) continue;
						h ^= (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
						h = Math.imul(h, 16777619) >>> 0;
						if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) nonWhite++;
					}
					hash = h;
				}
			}
			return { cls: c.className, w: c.width, h: c.height, x: Math.round(cr.left), y: Math.round(cr.top), hash: hash.toString(16), nonWhite };
		});
		return {
			hwnd: el.dataset.hwnd || el.dataset.w32Hwnd || null,
			cls: el.className,
			title: el.querySelector('.w32-title')?.textContent?.trim() || '',
			rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
			canvases,
		};
	});
	const hosts = [...document.querySelectorAll('.vo-window')].filter((el) => !el.hidden).map((el) => {
		const r = el.getBoundingClientRect();
		return {
			id: el.dataset.windowId || null,
			title: el.querySelector('.vo-window-title')?.textContent?.trim() || '',
			rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
		};
	});
	const dialogs = [...document.querySelectorAll('.vgtk-file-chooser, [role="dialog"], .w32-msgbox-backdrop')].map((d) => ({
		cls: d.className,
		text: (d.textContent || '').trim().slice(0, 200),
	}));
	return { windows, hosts, dialogs };
})()`;

// Measure exact pixel geometry and colors of the 0x10078 login dialog canvas.
const MEASURE_LOGIN_DIALOG = `(() => {
	const popup = [...document.querySelectorAll('.w32-window')].find((el) => el.classList.contains('w32-external-secondary'));
	const c = popup?.querySelector('canvas.w32-gdi-canvas');
	if (!c) return null;
	const ctx = c.getContext('2d');
	const img = ctx.getImageData(0, 0, c.width, c.height).data;
	const px = (x, y) => {
		const i = (y * c.width + x) * 4;
		return '#' + [img[i], img[i + 1], img[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('');
	};
	const findBox = (pred) => {
		let minX = c.width, minY = c.height, maxX = -1, maxY = -1, count = 0;
		for (let y = 0; y < c.height; y++) {
			for (let x = 0; x < c.width; x++) {
				const i = (y * c.width + x) * 4;
				if (pred(img[i], img[i + 1], img[i + 2], x, y)) {
					if (x < minX) minX = x;
					if (y < minY) minY = y;
					if (x > maxX) maxX = x;
					if (y > maxY) maxY = y;
					count++;
				}
			}
		}
		return count > 0 ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, count } : null;
	};
	const redOctagon = findBox((r, g, b) => r > 180 && g < 90 && b < 90);
	const blueBtn = findBox((r, g, b) => b > 200 && g > 130 && r < 40);
	const rightBtnBorder = blueBtn
		? findBox((r, g, b, x, y) => x > blueBtn.x + blueBtn.w + 4 && y >= blueBtn.y - 2 && y <= blueBtn.y + blueBtn.h + 2 && r < 235 && g < 235 && b < 235)
		: null;
	return {
		canvasSize: { w: c.width, h: c.height },
		bgColor: px(4, 4),
		redOctagon,
		redOctagonColor: redOctagon ? px(redOctagon.x + Math.floor(redOctagon.w / 2), redOctagon.y + 2) : null,
		blueBtn,
		blueBtnColor: blueBtn ? px(blueBtn.x + 6, blueBtn.y + 6) : null,
		rightBtnBorder,
	};
})()`;

async function sendKey(page, key, code, keyCode, modifiers = 0) {
	await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
	await pause(60);
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
}

async function main() {
	await mkdir(OUT_DIR, { recursive: true });
	const { server, port } = await serveDist();
	const base = `http://127.0.0.1:${port}`;
	console.log(`serving dist/ at ${base}`);

	const browser = await launchBrowser(9336, 'studio-auth-capture');
	const page = await openPage(browser.endpoint, { width: 1400, height: 900 });
	const report = { loginDialog: null, startPage: null, placeLoad: null, surfaces: [], console: [] };

	try {
		await page.goto(`${base}/`);
		await pause(4000);
		await page.eval(`globalThis.vibeosApps?.open('roblox-studio')`);

		let probe = await page.eval(PROBE);
		for (let i = 0; i < 40 && probe.windows.length < 2; i++) {
			await pause(1500);
			probe = await page.eval(PROBE);
		}
		await pause(2000);
		probe = await page.eval(PROBE);
		report.loginDialog = await page.eval(MEASURE_LOGIN_DIALOG);
		await page.screenshot(`${OUT_DIR}/layout-login-dialog.png`);
		console.log('loginDialog metrics:', JSON.stringify(report.loginDialog));

		// Click "Login via Browser"
		const btn = await page.eval(`(() => {
			const popup = [...document.querySelectorAll('.w32-window')].find((el) => el.classList.contains('w32-external-secondary'));
			const c = popup?.querySelector('canvas.w32-gdi-canvas');
			if (!c) return null;
			const r = c.getBoundingClientRect();
			return { x: Math.round(r.left + 173), y: Math.round(r.top + 116) };
		})()`);
		console.log('clicking Login via Browser at', btn);
		await page.click(btn.x, btn.y);

		// Poll up to 120s for authenticated top bar (canvases[0].nonWhite > 500) or StartPage.qml cards
		let prevHash = '';
		let settledStartPage = false;
		for (let i = 0; i < 40; i++) {
			await pause(3000);
			probe = await page.eval(PROBE);
			const primary = probe.windows[0];
			const mainC = primary?.canvases?.[0];
			const child = primary?.canvases?.[1] || mainC;
			const h = child?.hash || '';
			const nw = child?.nonWhite || 0;
			const mainNw = mainC?.nonWhite || 0;
			console.log(`  post-login poll ${i + 1}: wins=${probe.windows.length} mainNw=${mainNw} childNw=${nw} hash=${h}`);
			if (i >= 3 && probe.windows.length === 1 && (mainNw > 500 || nw > 18000)) {
				settledStartPage = true;
				await pause(4000);
				break;
			}
			prevHash = h;
		}
		probe = await page.eval(PROBE);
		await page.screenshot(`${OUT_DIR}/layout-start-page.png`);
		report.startPage = { settledStartPage, probe };
		console.log('captured layout-start-page.png, settled=', settledStartPage);

		// Now try Ctrl+O to open the real File > Open dialog and load Crossroads.rbxl
		const primaryCanvas = probe.windows[0]?.canvases?.[0];
		if (primaryCanvas) {
			await page.click(primaryCanvas.x + 200, primaryCanvas.y + 200);
			await pause(500);
		}
		await sendKey(page, 'o', 'KeyO', 79, 2); // Ctrl+O
		await pause(4000);
		let openProbe = await page.eval(PROBE);
		await page.screenshot(`${OUT_DIR}/layout-open-dialog.png`);
		console.log('after Ctrl+O: windows=', openProbe.windows.length, 'dialogs=', JSON.stringify(openProbe.dialogs));

		// Also try Ctrl+N (New Baseplate) if Ctrl+O didn't open a dialog
		await sendKey(page, 'n', 'KeyN', 78, 2); // Ctrl+N
		await pause(8000);
		let newProbe = await page.eval(PROBE);
		await page.screenshot(`${OUT_DIR}/layout-after-ctrl-n.png`);
		console.log('after Ctrl+N: windows=', newProbe.windows.length, 'hosts=', JSON.stringify(newProbe.hosts));

		report.placeLoad = { openProbe, newProbe };
		report.console = page.console.filter((l) => /win32|roblox|studio|oauth|qml|error|warn|fallback/i.test(l));
		await writeFile(`${OUT_DIR}/auth-capture-report.json`, JSON.stringify(report, null, 2));
		console.log('console highlights:', JSON.stringify(report.console.slice(-20), null, 1));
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
