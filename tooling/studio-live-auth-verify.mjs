#!/usr/bin/env node
// Fast live Chrome verification for https://roblox.in.net/studio and /studiowin
// after deploying the real authenticated snapshot + updated vibestudio-runtime.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { launchBrowser, openPage } from './cdp-browser.mjs';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const OUT_DIR = path.join(ROOT, '.studio-e2e-artifacts/live-auth-verify');
fs.mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveChrome() {
	for (const c of [
		process.env.VIBEOS_CHROME || '',
		'/opt/google/chrome/chrome',
		'/home/dev/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome',
	]) {
		if (c && fs.existsSync(c)) return c;
	}
	throw new Error('No Chrome binary found');
}

async function fetchSha256(url) {
	const res = await fetch(url, { cache: 'no-store' });
	const buf = Buffer.from(await res.arrayBuffer());
	return {
		status: res.status,
		etag: res.headers.get('etag'),
		bytes: buf.byteLength,
		sha256: crypto.createHash('sha256').update(buf).digest('hex'),
	};
}

async function checkRoute(browser, url, label) {
	const page = await openPage(browser.endpoint, { width: 1280, height: 760 });
	const t0 = Date.now();
	try {
		await page.goto(url);
		let diag = null;
		for (let i = 0; i < 60; i++) {
			await sleep(500);
			diag = await page
				.eval(`(() => {
					const d = window.__RBX_STUDIO_RUNTIME__;
					if (!d) return null;
					const tree = typeof d.getWindowTree === 'function' ? d.getWindowTree() : null;
					const loginVis = tree ? tree.windows.some((w) => w.hwnd === 0x10078 && w.visible) : null;
					const mainVis = tree ? tree.windows.some((w) => w.hwnd === 0x10024 && w.visible) : null;
					return {
						buildId: d.buildId,
						stage: d.stage,
						error: d.error,
						engine: d.engine,
						wasmHleLoaded: d.wasmHleLoaded,
						wasmSurfaceLoaded: d.wasmSurfaceLoaded,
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
						loginModalVisible: loginVis,
						mainWindowVisible: mainVis,
						wasmStats: typeof d.getWasmStats === 'function' ? d.getWasmStats() : null,
					};
				})()`)
				.catch(() => null);
			if (diag && (diag.stage === 'running' || diag.stage === 'error' || diag.stage === 'exited')) {
				if (diag.stage === 'running' && diag.framebufferUpdates > 0) break;
				if (diag.stage !== 'running') break;
			}
		}
		await sleep(2500);
		diag = await page
			.eval(`(() => {
				const d = window.__RBX_STUDIO_RUNTIME__;
				if (!d) return null;
				const tree = typeof d.getWindowTree === 'function' ? d.getWindowTree() : null;
				const loginVis = tree ? tree.windows.some((w) => w.hwnd === 0x10078 && w.visible) : null;
				const mainVis = tree ? tree.windows.some((w) => w.hwnd === 0x10024 && w.visible) : null;
				const loaderHidden = Boolean(document.getElementById('studio-loader')?.hidden);
				return {
					buildId: d.buildId,
					stage: d.stage,
					error: d.error,
					engine: d.engine,
					wasmHleLoaded: d.wasmHleLoaded,
					wasmSurfaceLoaded: d.wasmSurfaceLoaded,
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
					loginModalVisible: loginVis,
					mainWindowVisible: mainVis,
					loaderHidden,
					wasmStats: typeof d.getWasmStats === 'function' ? d.getWasmStats() : null,
				};
			})()`)
			.catch(() => diag);
		const bootWallMs = Date.now() - t0;
		const pngPath = path.join(OUT_DIR, `live-${label}.png`);
		await page.screenshot(pngPath);
		const ok = Boolean(
			diag &&
				diag.stage === 'running' &&
				diag.error === null &&
				diag.snapshotStage === 'authenticated' &&
				diag.authMode === 'guest-prebaked-auth' &&
				diag.loginModalVisible === false &&
				diag.mainWindowVisible === true &&
				diag.loaderHidden === true &&
				page.errors.length === 0,
		);
		return {
			url,
			ok,
			bootWallMs,
			diag,
			pngPath,
			pageErrors: page.errors.slice(0, 5),
			consoleTail: page.console.slice(-12),
		};
	} finally {
		await page.close().catch(() => {});
	}
}

async function main() {
	process.env.VIBEOS_CHROME = resolveChrome();
	const runtimeAsset = await fetchSha256(
		'https://roblox.in.net/vibestudio-runtime/vibestudio-runtime.js',
	);
	const authManifestAsset = await fetchSha256(
		'https://roblox.in.net/roblox-studio/auth-snapshot/studio-auth.manifest.json',
	);
	const browser = await launchBrowser(9343, 'studio-live-auth');
	try {
		const studioRes = await checkRoute(browser, 'https://roblox.in.net/studio', 'studio');
		const studioWinRes = await checkRoute(browser, 'https://roblox.in.net/studiowin', 'studiowin');
		const report = {
			ok: studioRes.ok && studioWinRes.ok,
			runtimeAsset,
			authManifestAsset,
			routes: { studio: studioRes, studiowin: studioWinRes },
		};
		fs.writeFileSync(path.join(OUT_DIR, 'live-auth-verify.json'), JSON.stringify(report, null, 2));
		console.log('=== LIVE AUTH VERIFY ===');
		console.log(JSON.stringify(report, null, 2));
		process.exit(report.ok ? 0 : 1);
	} finally {
		await browser.close();
	}
}

main().catch((err) => {
	console.error('LIVE AUTH VERIFY FAILED:', err);
	process.exit(1);
});
