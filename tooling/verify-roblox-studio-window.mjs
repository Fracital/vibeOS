#!/usr/bin/env node
// Verifies the Roblox Studio window in a real headless Chrome against a local
// dist/ server: initial layout, resize behaviour, the owned login popup, and
// the OAuth callback delivery path.
//
// Usage: node tooling/verify-roblox-studio-window.mjs [--out=DIR]

import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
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
	'.vds': 'application/octet-stream',
	'.vab': 'application/octet-stream',
	'.xml': 'application/xml; charset=utf-8',
	'.pem': 'application/x-pem-file',
	'.dll': 'application/octet-stream',
	'.exe': 'application/octet-stream',
};

function argValue(name, fallback) {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
}

const ROOT = resolve(argValue('root', new URL('..', import.meta.url).pathname));
const DIST = join(ROOT, 'dist');
const OUT_DIR = resolve(argValue('out', join(ROOT, '.studio-verify')));

async function serveDist() {
	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url, 'http://127.0.0.1');
			let rel = decodeURIComponent(url.pathname);
			if (rel.endsWith('/')) rel += 'index.html';
			const path = normalize(join(DIST, rel));
			if (!path.startsWith(DIST)) {
				res.writeHead(403).end('forbidden');
				return;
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
				// The native session needs a cross-origin isolated page.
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

// Measures every Win32 window, its client area, and its canvases, plus the
// host desktop windows (vo-window) that wrap them.
const WINDOW_PROBE = `(() => {
	const windows = [];
	for (const el of document.querySelectorAll('.w32-window')) {
		const r = el.getBoundingClientRect();
		const client = el.querySelector('.w32-client');
		const canvases = [...el.querySelectorAll('canvas')].map((c) => {
			const cr = c.getBoundingClientRect();
			return {
				cls: c.className,
				attrW: c.width,
				attrH: c.height,
				cssW: Math.round(cr.width),
				cssH: Math.round(cr.height),
				left: Math.round(cr.left),
				top: Math.round(cr.top),
			};
		});
		windows.push({
			hwnd: el.dataset.hwnd || null,
			cls: el.className,
			title: el.querySelector('.w32-title')?.textContent?.trim() || '',
			rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
			client: client ? (() => { const cr = client.getBoundingClientRect(); return { x: Math.round(cr.left), y: Math.round(cr.top), w: Math.round(cr.width), h: Math.round(cr.height) }; })() : null,
			canvases,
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
	return { windows, hosts, desktop: !!document.querySelector('.w32-desktop') };
})()`;

async function main() {
	await mkdir(OUT_DIR, { recursive: true });
	const { server, port } = await serveDist();
	const base = `http://127.0.0.1:${port}`;
	console.log(`serving dist/ at ${base}`);

	const browser = await launchBrowser(9333, 'studio-verify');
	const page = await openPage(browser.endpoint, { width: 1400, height: 900 });
	try {
		await page.goto(`${base}/`);
		await pause(5000);

		const api = await page.eval(`(() => {
			const keys = Object.keys(globalThis).filter((k) => /vibe|desktop|studio/i.test(k));
			return { keys, hasApi: !!globalThis.__vibeDesktopApi };
		})()`);
		console.log('globals:', JSON.stringify(api));

		await page.screenshot(`${OUT_DIR}/00-desktop.png`);

		// Launch the real Roblox Studio PE32 app through the app registry.
		const opened = await page.eval(`(async () => {
			const apps = globalThis.vibeosApps;
			if (!apps) return { ok: false, why: 'no vibeosApps' };
			try {
				apps.open('roblox-studio');
				return { ok: true };
			} catch (err) {
				return { ok: false, why: String(err) };
			}
		})()`);
		console.log('launch:', JSON.stringify(opened));

		await pause(20000);
		let probe = await page.eval(WINDOW_PROBE);
		// The bundle is 452 MiB, so the boot can take a while. Poll for the window.
		for (let i = 0; i < 60 && probe.windows.length === 0; i++) {
			await pause(5000);
			probe = await page.eval(WINDOW_PROBE);
			console.log(`  poll ${i + 1}: windows=${probe.windows.length}`);
		}
		console.log('windows:', JSON.stringify(probe, null, 1).slice(0, 5000));
		await page.screenshot(`${OUT_DIR}/01-initial.png`);

		// ---- Step 2: resize the outer Studio window from 1026x740 to 1186x800.
		const resized = await page.eval(`(() => {
			const hosts = [...document.querySelectorAll('.vo-window')].filter((el) => !el.hidden);
			const studio = hosts.find((el) => /Roblox/i.test(el.querySelector('.vo-window-title')?.textContent || ''));
			if (!studio) return { ok: false, why: 'no Roblox Studio host window' };
			const before = (() => { const r = studio.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })();
			studio.style.width = '1186px';
			studio.style.height = '800px';
			window.dispatchEvent(new Event('resize'));
			return { ok: true, before, id: studio.dataset.windowId };
		})()`);
		console.log('resize request:', JSON.stringify(resized));
		await pause(4000);
		const afterResize = await page.eval(WINDOW_PROBE);
		console.log('after resize hosts:', JSON.stringify(afterResize.hosts));
		console.log('after resize windows:', JSON.stringify(afterResize.windows.map((w) => ({ cls: w.cls, rect: w.rect, canvases: w.canvases.map((c) => ({ cls: c.cls, attrW: c.attrW, attrH: c.attrH, cssW: c.cssW, cssH: c.cssH, left: c.left, top: c.top })) }))));
		await page.screenshot(`${OUT_DIR}/02-resized.png`);

		// ---- Step 3: click the "Login via Browser" button in the 0x10078 popup.
		// The button is the blue region of the popup canvas. Its centre in guest
		// coordinates is (95 + 177 / 2, 107 + 29 / 2) = (183, 121).
		const clickTarget = await page.eval(`(() => {
			const popup = [...document.querySelectorAll('.w32-window')].find((el) => el.classList.contains('w32-external-secondary'));
			if (!popup) return { ok: false, why: 'no popup' };
			const canvas = popup.querySelector('canvas.w32-gdi-canvas');
			if (!canvas) return { ok: false, why: 'no canvas' };
			const r = canvas.getBoundingClientRect();
			return { ok: true, x: Math.round(r.left + 183), y: Math.round(r.top + 121), w: Math.round(r.width), h: Math.round(r.height) };
		})()`);
		console.log('click target:', JSON.stringify(clickTarget));
		if (clickTarget.ok) {
			await page.mouse('mousePressed', clickTarget.x, clickTarget.y);
			await page.mouse('mouseReleased', clickTarget.x, clickTarget.y);
		}
		await pause(8000);
		await page.screenshot(`${OUT_DIR}/03-after-click.png`);

		const oauthLog = page.console.filter((l) => /oauth|authorize|callback/i.test(l));
		console.log('oauth console lines:', JSON.stringify(oauthLog, null, 1).slice(0, 3000));

		const afterClick = await page.eval(WINDOW_PROBE);
		console.log('after click windows:', JSON.stringify(afterClick.windows.map((w) => ({ cls: w.cls, rect: w.rect }))));
		await pause(10000);
		await page.screenshot(`${OUT_DIR}/04-post-login.png`);
		const afterLogin = await page.eval(WINDOW_PROBE);
		console.log('after login windows:', JSON.stringify(afterLogin.windows.map((w) => ({ cls: w.cls, rect: w.rect }))));

		console.log('page errors:', page.errors.length);
		for (const e of page.errors.slice(0, 8)) console.log('  err:', String(e).slice(0, 300));
		console.log('console tail:', JSON.stringify(page.console.slice(-12)));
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
