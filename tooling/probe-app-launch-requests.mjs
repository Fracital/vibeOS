#!/usr/bin/env node
// Network requests and time to first window for Win32 catalog app launches in
// headless Chromium, cold (fresh profile) and warm (same profile after a reload).
//
// For each app id it starts a fresh browser profile, loads the desktop, waits
// until the page is idle, opens the app through window.vibeosApps.open and
// records every request made from the launch until the app's first guest
// window (.w32-window with a size) is on screen, or for an *-hle-desktop id
// until the vibeos-explorer:<profile>:first-window mark. It then reloads the
// page in the same profile and launches again (warm). Module requests that a
// production build bundles (/src/, /@vite/, /@fs/, /node_modules/, .ts, .mjs)
// are counted apart from data requests.
//
// Usage: node tooling/probe-app-launch-requests.mjs [base url]
//   [--apps=win2k-notepad,win2k-calc] [--json=out.json] [--cdp-port=9483]
//   [--timeout-ms=60000] [--settle-ms=2500] [--trace=tooling/data/app-bundle-traces.json]
//   [--no-bundles]
// --no-bundles blocks /app-bundles/, which measures the per-file paths for a paired comparison.
// --trace records, for the cold launch with /app-bundles/ blocked, what each launch asked
// the bundle layer for (src/nt/appBundles.ts: catalog binaries and URLs) until a second
// after its first window, and merges it into that file for tooling/build-app-bundles.mjs.
// --trace-add keeps the bundles on and adds what a launch still fetched past its bundle to
// the launch's record, so a second pass closes what the first build left out.
// VIBEOS_CHROME_PROFILE_DIR puts the profiles on disk (cdp-browser.mjs).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://127.0.0.1:4321/').replace(/\/?$/, '/');
const defaultApps = 'win2k-notepad,win2k-calc,winxp-mspaint,win2k-winmine,winxp-wordpad,winxp-charmap,winxp-pinball,winxp-hle-desktop';
const apps = argValue('apps', defaultApps).split(',').filter(Boolean);
const cdpPort = Number(argValue('cdp-port', '9483'));
const timeoutMs = Number(argValue('timeout-ms', '60000'));
const settleMs = Number(argValue('settle-ms', '2500'));
const tracePath = argValue('trace', '');
const traceAdd = args.includes('--trace-add');
const noBundles = args.includes('--no-bundles');

// other agents edit the tree constantly; a vite HMR reload mid-launch would void the run
const stubHmr = `(() => {
	const Real = window.WebSocket;
	window.WebSocket = function (url, protocols) {
		if (String(url).includes('vite-hmr') || /[?&]token=/.test(String(url))) {
			const fake = new EventTarget();
			fake.readyState = 0;
			fake.send = () => {};
			fake.close = () => {};
			return fake;
		}
		return new Real(url, protocols);
	};
	window.WebSocket.prototype = Real.prototype;
	Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
	try { localStorage.setItem('vibeos.welcome.showOnBoot.v1', 'false'); } catch {}
})();`;

const isModuleUrl = (url) => {
	const u = new URL(url);
	if (u.origin !== new URL(base).origin) return false;
	return /^\/(src|@vite|@fs|@id|node_modules)\//.test(u.pathname) || /\.(ts|mjs|tsx|jsx|css)$/.test(u.pathname) || u.searchParams.has('v');
};

const firstWindowExpr = (appId) => {
	const hle = /^(\w+)-hle-desktop$/.exec(appId);
	if (hle) {
		return `performance.getEntriesByType('mark').some((e) => e.name === 'vibeos-explorer:${hle[1]}:first-window') ? performance.now() : null`;
	}
	return `[...document.querySelectorAll('.w32-window')].some((n) => { const r = n.getBoundingClientRect(); return r.width > 20 && r.height > 20; }) ? performance.now() : null`;
};

const traceInit = `window.__vibeosAppBundleTrace = { current: null, records: {}, opened: {} };`;

async function launchOnce(page, appId, net) {
	await page.goto(base);
	await page.waitFor('!!window.vibeosApps && !!document.querySelector(".vo-panel")', 'desktop', 120000);
	await pause(settleMs);
	net.length = 0;
	net.recording = true;
	const t0Wall = Date.now();
	const t0 = await page.eval(`(performance.clearMarks(), window.vibeosApps.open(${JSON.stringify(appId)}), performance.now())`);
	let ttfw = null;
	let error;
	try {
		const at = await page.waitFor(firstWindowExpr(appId), 'first window', timeoutMs, (v) => typeof v === 'number');
		ttfw = Math.round(at - t0);
	} catch (err) {
		error = String(err.message).slice(0, 200);
	}
	if (tracePath && ttfw !== null) await pause(1000);
	const traced = tracePath ? await page.eval('JSON.stringify(window.__vibeosAppBundleTrace ?? null)').then((t) => JSON.parse(t)) : null;
	net.recording = false;
	const reqs = [...net];
	const data = reqs.filter((r) => !isModuleUrl(r.url));
	const modules = reqs.filter((r) => isModuleUrl(r.url));
	const network = data.filter((r) => !r.fromCache);
	// app payload: catalogs, binaries, snapshots, AOT modules and bundles, not desktop icons
	const isApp = (r) => /\/(catalogs|vibedos|app-bundles|win32-games)\//.test(new URL(r.url).pathname);
	const appNet = network.filter(isApp);
	return {
		traced,
		appNetworkRequests: appNet.length,
		appBytes: appNet.reduce((s, r) => s + (r.bytes ?? 0), 0),
		ttfwMs: ttfw,
		error,
		dataRequests: data.length,
		networkRequests: network.length,
		cachedRequests: data.length - network.length,
		moduleRequests: modules.length,
		bytes: network.reduce((s, r) => s + (r.bytes ?? 0), 0),
		urls: data.map((r) => `${r.fromCache ? 'cache ' : ''}${r.status ?? '-'} ${Math.round(r.startMs - t0Wall)}ms ${r.url.replace(/^https?:\/\/[^/]+/, (o) => (o === new URL(base).origin ? '' : o))}`),
	};
}

const browserResults = [];
// merges the traced launches into the trace file; called after every app, so a long
// catalog run keeps what it has if it stops early
function writeTraces(results) {
	if (!tracePath) return;
	const file = existsSync(tracePath) ? JSON.parse(readFileSync(tracePath, 'utf8')) : { schemaVersion: 1, launches: {} };
	for (const r of results) {
		const t = r.cold?.traced;
		if (!t) continue;
		// a launch that shows no window in the time limit still keeps what it fetched
		if (r.cold.ttfwMs === null) console.log(`${r.appId}: no first window, keeping what it fetched in ${timeoutMs} ms`);
		for (const [key, rec] of Object.entries(t.records)) {
			const uniq = (list, f) => [...new Map(list.map((x) => [f(x), x])).values()];
			const prev = traceAdd ? file.launches[key] : null;
			// extraUrls: fetched past a built bundle, kept by the builder as they are
			file.launches[key] = {
				appId: r.appId,
				bins: uniq([...(prev?.bins ?? []), ...rec.bins], (b) => `${b.osId}:${b.name.toLowerCase()}:${b.preferArch ?? ''}`),
				urls: traceAdd ? (prev?.urls ?? []) : uniq(rec.urls, (u) => u),
				extraUrls: uniq([...(prev?.extraUrls ?? []), ...(traceAdd ? rec.urls : [])], (u) => u),
			};
		}
	}
	file.generatedAt = new Date().toISOString();
	file.launches = Object.fromEntries(Object.entries(file.launches).sort(([a], [b]) => a.localeCompare(b)));
	writeFileSync(tracePath, JSON.stringify(file, null, '\t') + '\n');
	for (const r of results) delete r.cold?.traced;
}

for (const appId of apps) {
	const browser = await launchBrowser(cdpPort, 'app-launch');
	const net = [];
	net.recording = false;
	const byId = new Map();
	const onEvent = (msg) => {
		const p = msg.params;
		if (msg.method === 'Network.requestWillBeSent') {
			if (!net.recording || /^(data|blob|chrome-extension):/.test(p.request.url)) return;
			const r = { url: p.request.url, startMs: p.wallTime * 1000, fromCache: false };
			byId.set(p.requestId, r);
			net.push(r);
		} else if (msg.method === 'Network.responseReceived') {
			const r = byId.get(p.requestId);
			if (!r) return;
			r.status = p.response.status;
			if (p.response.fromDiskCache || p.response.fromServiceWorker || p.response.fromPrefetchCache) r.fromCache = true;
		} else if (msg.method === 'Network.requestServedFromCache') {
			const r = byId.get(p.requestId);
			if (r) r.fromCache = true;
		} else if (msg.method === 'Network.loadingFailed') {
			// a request --no-bundles or --trace blocked never reached the network
			const r = byId.get(p.requestId);
			const i = r && p.blockedReason ? net.indexOf(r) : -1;
			if (i >= 0) net.splice(i, 1);
		} else if (msg.method === 'Network.loadingFinished') {
			const r = byId.get(p.requestId);
			if (r) r.bytes = p.encodedDataLength;
		}
	};
	const out = { appId };
	try {
		const page = await openPage(browser.endpoint, { width: 1280, height: 800, onEvent });
		await page.send('Page.addScriptToEvaluateOnNewDocument', { source: stubHmr });
		await page.send('Network.enable');
		if (tracePath) {
			await page.send('Page.addScriptToEvaluateOnNewDocument', { source: traceInit });
			if (!traceAdd) await page.send('Network.setBlockedURLs', { urls: ['*/app-bundles/*'] });
			out.cold = await launchOnce(page, appId, net);
		} else {
			if (noBundles) await page.send('Network.setBlockedURLs', { urls: ['*/app-bundles/*'] });
			out.cold = await launchOnce(page, appId, net);
			out.warm = await launchOnce(page, appId, net);
		}
		out.exceptions = page.errors.slice(0, 6).map((e) => String(e).slice(0, 200));
		await page.close();
	} catch (err) {
		out.error = String(err?.message ?? err).slice(0, 300);
	}
	await browser.close();
	browserResults.push(out);
	writeTraces([out]);
	const fmt = (r) => (r ? `${r.ttfwMs ?? 'none'} ms, app ${r.appNetworkRequests} req ${(r.appBytes / 1024).toFixed(0)} KiB, all ${r.networkRequests} net + ${r.cachedRequests} cached data req, ${(r.bytes / 1024).toFixed(0)} KiB, ${r.moduleRequests} module req${r.error ? ` (${r.error})` : ''}` : '-');
	console.log(`${appId.padEnd(18)} cold ${fmt(out.cold)} | warm ${fmt(out.warm)}${out.error ? ` | ERROR ${out.error}` : ''}`);
}
const jsonPath = argValue('json', '');
if (jsonPath) writeFileSync(jsonPath, JSON.stringify(browserResults, null, 1));
