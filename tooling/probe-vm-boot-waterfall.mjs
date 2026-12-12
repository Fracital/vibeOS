// vibeBox VM boot and resume waterfall: boots one vibeDOS preset per run in a
// headless Chromium and records every network request of the page, the
// /vibedos-host frame and the emulator workers (CDP Network events in every
// target), next to the session's boot trace (src/dom/vibebox/vmBootTrace.ts).
// The page is any 404 path of a running dev server, so the desktop shell does
// not compete with the VM for the network or the CPU; it imports the bridge
// module and starts a VibeDosSession for the preset directly.
//
//   node tooling/probe-vm-boot-waterfall.mjs --base http://localhost:4329
//     [--os winxp,winnt4,win98,tiny10] [--mode resume|cold] [--throttle 50]
//     [--window 60] [--warm 1] [--cdp-port 9712] [--json out.json]
//     [--working-sets public/catalogs/vm-working-sets.json] [--waterfall]
//     [--no-manifest]
//
// Each OS gets a fresh browser profile: the first run is cold (empty HTTP
// cache and CacheStorage), then --warm more runs reuse the profile.
// --throttle N emulates an N Mbit/s downlink (20 ms latency) on the page
// target, which issues every snapshot, extent map and pack request; the
// frame and worker only load code, which a dev server serves unbundled.
//
// first frame: the runner's 'ready' message (worker published its first
// frame). interactive (resume): the end of the last guest disk read that
// waited on the network or a decode (50 ms or more) within --window seconds
// after the first frame, or the first frame when no read waited.
// interactive (--mode cold): the desktop, the start of the first graphical
// screen whose screenshot stays identical, with no guest disk read, over five
// polls 2 s apart (up to --cold-timeout seconds); --screenshots DIR keeps it.
//
// --working-sets FILE merges each cold-cache run's pack first-use order into
// FILE under the preset key and mode (the manifest the bridge prefetches).
// hit rate: of the packs guest disk reads touched, the share that was already
// decoded in memory, had a fetch in flight or finished (prefetch, read-ahead,
// a decode still running) or came from CacheStorage when the read arrived;
// the rest waited on a network fetch the read itself started. "first" counts
// each pack once, at the first guest read that touched it; "all" counts every
// read and pack pair. --no-manifest leaves the static boot manifest out of the
// prefetch plan (localStorage vibebox.bootManifest=off) for A/B runs.
// Run under /home/dev/.cache/vibeos-coord/slot browser.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { chromePath, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : fallback;
};
const base = option('--base', 'http://localhost:4329');
const oses = option('--os', 'winxp,winnt4,win98,tiny10').split(',').filter(Boolean);
const mode = option('--mode', 'resume');
const throttleMbps = Number(option('--throttle', '0'));
const windowMs = Number(option('--window', '60')) * 1000;
const warmRuns = Number(option('--warm', '1'));
const cdpPort = Number(option('--cdp-port', '9712'));
const jsonOut = option('--json', null);
const workingSetsOut = option('--working-sets', null);
const printWaterfall = args.includes('--waterfall');
const readyTimeoutMs = Number(option('--ready-timeout', '240')) * 1000;
const coldTimeoutMs = Number(option('--cold-timeout', '600')) * 1000;
const shotDir = option('--screenshots', null);
const noManifest = args.includes('--no-manifest');
if (cdpPort === 9357) throw Error('CDP port 9357 is reserved');

const category = (url) => {
	if (/\.vds(\.br)?(\?|$)/.test(url)) return 'snapshot';
	if (/\.vext(\.br)?(\?|$)/.test(url)) return 'extent-map';
	if (/\.vpack(\.br)?(\?|$)/.test(url)) return 'pack';
	if (/vm-working-sets\.json/.test(url)) return 'manifest';
	if (/\/catalogs\//.test(url)) return 'catalog';
	if (/\.wasm(\.br)?(\?|$)/.test(url)) return 'wasm';
	if (/\.(woff2?|ttf|otf)(\?|$)/.test(url)) return 'font';
	if (/\.(png|jpe?g|gif|webp|svg|ico)(\?|$)/.test(url)) return 'image';
	if (/\.(img|iso)(\?|$)/.test(url)) return 'disk-image';
	if (/\/(src|node_modules|@vite|@fs|@id|_astro)\/|\.(m?js|ts|css)(\?|$)|vibedos-host/.test(url)) return 'code';
	return 'other';
};

async function connect() {
	const profile = mkdtempSync(path.join(os.tmpdir(), 'vibeos-vm-waterfall-'));
	const child = spawn(
		chromePath,
		[
			'--headless=new',
			`--remote-debugging-port=${cdpPort}`,
			`--user-data-dir=${profile}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--enable-unsafe-swiftshader',
			'--window-size=1280,900',
			'about:blank',
		],
		{ stdio: 'ignore' }
	);
	let version;
	for (let i = 0; i < 100 && !version; i++) {
		await pause(100);
		try {
			version = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
		} catch {
			// not listening yet
		}
	}
	if (!version) {
		child.kill('SIGKILL');
		throw Error('Chromium did not open its CDP port');
	}
	const target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((t) => t.type === 'page');
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((ok, fail) => {
		socket.onopen = ok;
		socket.onerror = fail;
	});
	let serial = 0;
	const pending = new Map();
	const listeners = new Set();
	socket.onmessage = ({ data }) => {
		const message = JSON.parse(data);
		if (message.id && pending.has(message.id)) {
			const { ok, fail } = pending.get(message.id);
			pending.delete(message.id);
			if (message.error) fail(Error(JSON.stringify(message.error)));
			else ok(message.result);
			return;
		}
		for (const listener of listeners) listener(message);
	};
	const send = (method, params = {}, sessionId) =>
		new Promise((ok, fail) => {
			const id = ++serial;
			pending.set(id, { ok, fail });
			socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
		});
	return {
		version: version.Browser,
		send,
		listeners,
		async close() {
			socket.close();
			child.kill('SIGTERM');
			await pause(500);
			child.kill('SIGKILL');
			rmSync(profile, { recursive: true, force: true });
		},
	};
}

// the dev server is shared with other agents: an HMR full reload from their
// edits would wipe the running VM, so the vite-hmr socket never opens (page
// and the /vibedos-host frame)
const noHmr = `(()=>{const W=window.WebSocket;window.WebSocket=function(u,p){if(String(p).includes('vite-hmr')){return Object.assign(new EventTarget(),{readyState:0,send(){},close(){},url:String(u),protocol:'vite-hmr'});}return new W(u,p);};window.WebSocket.prototype=W.prototype;Object.assign(window.WebSocket,{CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3});})()`;

// request records keyed by session and request id; times are wall-clock ms
function networkRecorder(cdp) {
	const requests = new Map();
	const sessions = new Map([['', { type: 'page', url: '' }]]);
	const offsets = new Map();
	const wall = (sessionId, ts) => {
		const off = offsets.get(sessionId ?? '');
		return off === undefined ? null : (ts + off) * 1000;
	};
	cdp.listeners.add(async (message) => {
		const sid = message.sessionId ?? '';
		const p = message.params;
		switch (message.method) {
			case 'Network.requestWillBeSent': {
				offsets.set(sid, p.wallTime - p.timestamp);
				const key = sid + '/' + p.requestId;
				const prev = requests.get(key);
				requests.set(key, {
					target: sessions.get(sid)?.type ?? 'unknown',
					url: p.request.url,
					method: p.request.method,
					range: p.request.headers?.Range ?? p.request.headers?.range ?? null,
					start: p.wallTime * 1000,
					end: null,
					bytes: prev?.bytes ?? 0,
					status: null,
					fromCache: false,
					failed: null,
				});
				break;
			}
			case 'Network.responseReceived': {
				const r = requests.get(sid + '/' + p.requestId);
				if (r) {
					r.status = p.response.status;
					r.fromCache = Boolean(p.response.fromDiskCache || p.response.fromMemoryCache || p.response.fromPrefetchCache);
				}
				break;
			}
			case 'Network.loadingFinished': {
				const r = requests.get(sid + '/' + p.requestId);
				if (r) {
					r.end = wall(sid, p.timestamp);
					r.bytes = p.encodedDataLength;
				}
				break;
			}
			case 'Network.loadingFailed': {
				const r = requests.get(sid + '/' + p.requestId);
				if (r) {
					r.end = wall(sid, p.timestamp);
					r.failed = p.errorText;
				}
				break;
			}
			case 'Target.attachedToTarget': {
				const { sessionId, targetInfo } = p;
				sessions.set(sessionId, { type: targetInfo.type, url: targetInfo.url });
				try {
					if (targetInfo.type === 'iframe') {
						await cdp.send('Page.enable', {}, sessionId).catch(() => {});
						await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: noHmr }, sessionId).catch(() => {});
					}
					await cdp.send('Network.enable', {}, sessionId).catch(() => {});
					await cdp.send('Network.setCacheDisabled', { cacheDisabled: false }, sessionId).catch(() => {});
					await cdp
						.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId)
						.catch(() => {});
				} finally {
					await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
				}
				break;
			}
		}
	});
	return { requests, reset: () => requests.clear() };
}

const startScript = (preset, cold) => `(async()=>{
	const {vibeBoxStore}=await import('/src/dom/vibebox/model.ts');
	const bridge=await import('/src/dom/vibebox/vibeDosBridge.ts');
	const cfg=vibeBoxStore.resolveVm(${JSON.stringify(preset)});
	if(!cfg)return 'no preset';
	const div=document.createElement('div');
	div.style.cssText='position:fixed;left:0;top:0;width:1024px;height:768px;background:#000';
	document.body.replaceChildren(div);
	const bench=window.__bench={presetKey:cfg.presetKey,t0:performance.now(),ready:null,errors:[],progress:[]};
	const session=new bridge.VibeDosSession(cfg);
	window.__benchSession=session;
	session.start(div,{
		onReady:()=>{if(bench.ready===null)bench.ready=performance.now();},
		onError:(m)=>bench.errors.push(String(m)),
		onProgress:(l,f)=>bench.progress.push([Math.round(performance.now()-bench.t0),l,f]),
		onScreenSize:(w,h,g)=>{bench.screen={w,h,g};},
	},{cold:${cold}}).catch((e)=>bench.errors.push(String(e)));
	return cfg.presetKey;
})()`;

const collectScript = `(()=>{
	const traces=(window.__vibeboxBootTraces||[]).map(t=>t.toJSON());
	const s=window.__benchSession;
	return {bench:window.__bench,trace:traces[traces.length-1]??null,instructions:s?s.getInstructionCounter():0};
})()`;

function packHitRate(trace) {
	const fetches = new Map();
	for (const f of trace?.fetches ?? []) {
		if (!fetches.has(f.url)) fetches.set(f.url, []);
		fetches.get(f.url).push(f);
	}
	const classify = (d, id) => {
		if (!d.fetchedPacks.includes(id)) return 'memory';
		const list = fetches.get(trace.packUrls[id]) ?? [];
		if (list.some((f) => f.start < d.start)) return 'inflight';
		if (list.some((f) => f.source === 'cache')) return 'cache';
		return 'miss';
	};
	const empty = () => ({ memory: 0, inflight: 0, cache: 0, miss: 0, total: 0, rate: null });
	const first = empty();
	const all = empty();
	const seen = new Set();
	for (const d of trace?.demands ?? []) {
		if (d.ahead) continue;
		for (const id of d.packs ?? d.fetchedPacks) {
			const kind = classify(d, id);
			all[kind]++;
			all.total++;
			if (seen.has(id)) continue;
			seen.add(id);
			first[kind]++;
			first.total++;
		}
	}
	for (const r of [first, all]) r.rate = r.total ? (r.total - r.miss) / r.total : null;
	// prefetched packs no read of any kind touched by the end of the run
	const touched = new Set((trace?.packs ?? []).map((p) => trace.packUrls[p.id]));
	const packFetches = (trace?.fetches ?? []).filter((f) => /\.vpack(\.br)?$/.test(f.url));
	const unused = packFetches.filter((f) => !touched.has(f.url));
	return {
		first,
		all,
		packFetches: packFetches.length,
		unusedPacks: unused.length,
		unusedBytes: unused.reduce((s, f) => s + f.bytes, 0),
	};
}

async function runOnce(cdp, net, preset, label) {
	const evaluate = async (expression) => {
		const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
		if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
		return r.result.value;
	};
	await cdp.send('Page.navigate', { url: 'about:blank' });
	await pause(300);
	await cdp.send('Page.navigate', { url: `${base}/__vm-waterfall-bench` });
	for (let i = 0; i < 100; i++) {
		await pause(100);
		if ((await evaluate('document.readyState').catch(() => '')) === 'complete') break;
	}
	net.reset();
	// other agents edit the served modules while this runs: a module caught
	// mid-edit throws on import, so reload and retry for a while
	let started = null;
	for (let attempt = 0; started === null; attempt++) {
		try {
			started = await evaluate(startScript(preset, mode === 'cold'));
		} catch (err) {
			if (attempt >= 20) throw err;
			console.log(`   start failed (${String(err.message).split('\n')[0]}), retrying in 15 s`);
			await pause(15000);
			await cdp.send('Page.navigate', { url: `${base}/__vm-waterfall-bench?retry=${attempt}` });
			await pause(1500);
			net.reset();
		}
	}
	if (started === 'no preset') throw Error(`no vibeBox preset for ${preset}`);
	const end = Date.now() + readyTimeoutMs;
	let data;
	for (;;) {
		data = await evaluate(collectScript);
		if (data.bench?.ready || data.bench?.errors.length || Date.now() > end) break;
		await pause(200);
	}
	let desktopMs = null;
	if (data.bench?.ready && mode === 'cold') {
		// desktop: a graphical screen whose screenshot stays identical for 5 polls 2 s apart
		const until = Date.now() + coldTimeoutMs;
		let last = null;
		let same = 0;
		let since = null;
		let lastPng = null;
		while (Date.now() < until) {
			await pause(2000);
			const shot = await evaluate(`(()=>{const s=window.__benchSession,b=window.__bench;const u=s?s.captureScreenshot():null;const tr=(window.__vibeboxBootTraces||[]).at(-1);return {u:u?u.length+':'+u.slice(-64):null,png:u,g:b.screen?b.screen.g:false,w:b.screen?b.screen.w:0,reads:tr?tr.demands.filter(d=>!d.ahead).length:0,t:Math.round(performance.now()-b.t0)};})()`).catch(() => null);
			if (!shot || !shot.u || !shot.g || shot.w < 640) {
				last = null;
				same = 0;
				continue;
			}
			// identical screen and no guest disk read in between: the boot has settled
			const key = shot.u + '/' + shot.reads;
			lastPng = shot.png;
			if (key === last) {
				if (++same >= 5) {
					desktopMs = since;
					break;
				}
			} else {
				last = key;
				same = 0;
				since = shot.t;
			}
		}
		if (lastPng && shotDir) {
			const file = path.join(shotDir, `${preset}-${label.replace(/[^a-z0-9]+/gi, '-')}.png`);
			writeFileSync(file, Buffer.from(lastPng.split(',')[1], 'base64'));
			console.log(`   desktop screenshot ${file}`);
		}
		if (desktopMs !== null) await pause(Math.min(windowMs, 10000));
	} else if (data.bench?.ready) await pause(windowMs);
	data = await evaluate(collectScript);
	await evaluate('window.__benchSession&&window.__benchSession.destroy()').catch(() => {});
	await pause(300);
	const { trace } = data;
	const bench = data.bench ?? { ready: null, t0: 0, errors: ["page lost its state (reload?)"] };
	const origin = trace ? trace.timeOrigin + trace.t0 : 0;
	const rel = (t) => (t === null || t === undefined ? null : Math.round(t - origin));
	const readyAt = bench.ready === null ? null : Math.round(bench.ready - bench.t0);
	const fetchedByBlockingRead = new Set();
	const packUrlOf = (id) => trace?.packUrls?.[id] ?? null;
	let lastBlocking = null;
	for (const d of trace?.demands ?? []) {
		if (d.ahead || d.end - d.start < 50) continue;
		if (readyAt !== null && d.end > readyAt + windowMs) continue;
		for (const id of d.fetchedPacks) fetchedByBlockingRead.add(packUrlOf(id));
		if (lastBlocking === null || d.end > lastBlocking) lastBlocking = d.end;
	}
	const extentDir = trace?.extentMapUrl ? trace.extentMapUrl.replace(/[^/]*$/, '') : null;
	const background = new Set((trace?.fetches ?? []).filter((f) => f.priority >= 2).map((f) => f.url));
	const rows = [...net.requests.values()]
		.filter((r) => !r.url.startsWith('data:') && !r.url.startsWith('blob:'))
		.map((r) => {
			const cat = category(r.url);
			let blocking = false;
			if (cat === 'pack') {
				blocking = fetchedByBlockingRead.has(r.url) || (readyAt !== null && rel(r.end) !== null && rel(r.end) <= readyAt && !background.has(r.url));
			} else if (readyAt !== null && rel(r.end) !== null && rel(r.end) <= readyAt && !background.has(r.url)) {
				blocking = cat !== 'image' && cat !== 'other';
			}
			return {
				target: r.target,
				cat,
				url: extentDir && r.url.startsWith(extentDir) ? r.url.slice(extentDir.length) : r.url.replace(base, ''),
				start: rel(r.start),
				end: rel(r.end),
				bytes: r.bytes,
				status: r.status,
				cache: r.fromCache,
				failed: r.failed,
				blocking,
			};
		})
		.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
	const sum = (list) => list.reduce((s, r) => s + (r.bytes || 0), 0);
	const byCat = {};
	for (const r of rows) {
		const c = (byCat[r.cat] ??= { requests: 0, bytes: 0, first: null, last: null, blocking: 0 });
		c.requests++;
		c.bytes += r.bytes || 0;
		if (r.start !== null) c.first = c.first === null ? r.start : Math.min(c.first, r.start);
		if (r.end !== null) c.last = c.last === null ? r.end : Math.max(c.last, r.end);
		if (r.blocking) c.blocking++;
	}
	const assetBytes = sum(rows.filter((r) => r.cat !== 'code'));
	const sizes = new Map();
	for (const r of net.requests.values()) if (r.bytes > 0 && !r.fromCache) sizes.set(r.url, Math.max(sizes.get(r.url) ?? 0, r.bytes));
	const result = {
		label,
		preset,
		mode,
		throttleMbps,
		firstFrameMs: readyAt,
		interactiveMs:
			mode === 'cold' ? desktopMs : readyAt === null ? null : Math.max(readyAt, lastBlocking ?? 0),
		desktopMs,
		marks: trace?.marks ?? {},
		errors: bench.errors,
		instructions: data.instructions,
		totalBytes: sum(rows),
		assetBytes,
		requests: rows.length,
		hitRate: packHitRate(trace),
		blockingReads: (trace?.demands ?? []).filter((d) => !d.ahead && d.end - d.start >= 50).length,
		demandReads: (trace?.demands ?? []).filter((d) => !d.ahead).length,
		byCategory: byCat,
		trace,
		rows,
		sizes,
	};
	const mb = (b) => (b / 1048576).toFixed(1);
	console.log(
		`\n== ${label}: first frame ${result.firstFrameMs ?? 'NONE'} ms, interactive ${result.interactiveMs ?? 'NONE'} ms, ` +
			`${mb(result.totalBytes)} MB in ${rows.length} requests (assets ${mb(assetBytes)} MB), ` +
			`${result.blockingReads}/${result.demandReads} guest reads waited${bench.errors.length ? ', errors: ' + bench.errors.join('; ') : ''}`
	);
	console.log('   marks ' + Object.entries(result.marks).map(([k, v]) => `${k}=${Math.round(v)}`).join(' '));
	const hr = result.hitRate;
	const pct = (r) => (r.rate === null ? 'n/a' : `${(r.rate * 100).toFixed(1)}%`);
	console.log(
		`   pack hit rate first ${pct(hr.first)} (${hr.first.total - hr.first.miss}/${hr.first.total}: memory ${hr.first.memory} inflight ${hr.first.inflight} cache ${hr.first.cache} miss ${hr.first.miss}), ` +
			`all ${pct(hr.all)} (${hr.all.total - hr.all.miss}/${hr.all.total}); ${hr.packFetches} pack fetches, ${hr.unusedPacks} unused (${mb(hr.unusedBytes)} MB)`
	);
	for (const [c, v] of Object.entries(byCat).sort((a, b) => b[1].bytes - a[1].bytes))
		console.log(`   ${c.padEnd(11)} ${String(v.requests).padStart(4)} req ${mb(v.bytes).padStart(7)} MB  ${String(v.first).padStart(6)}..${String(v.last).padStart(6)} ms  blocking ${v.blocking}`);
	if (printWaterfall)
		for (const r of rows.filter((r) => r.cat !== 'code'))
			console.log(
				`     ${String(r.start).padStart(6)} ${String(r.end).padStart(6)} ${mb(r.bytes).padStart(6)}MB ${r.blocking ? 'BLOCK' : '     '} ${r.cache ? 'cache' : '     '} ${r.target.padEnd(6)} ${r.url}`
			);
	return result;
}

// URL of TARGET relative to the extent map BASE ("winxp-base-000.vpack.br", "../programs/calc.vpack.br")
const relativeTo = (base, target) => {
	const b = new URL(base);
	const t = new URL(target);
	if (b.origin !== t.origin) return target;
	const from = b.pathname.split('/').slice(0, -1);
	const to = t.pathname.split('/');
	let i = 0;
	while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
	return '../'.repeat(from.length - i) + to.slice(i).join('/');
};

function mergeWorkingSet(file, result, sizes) {
	const trace = result.trace;
	if (!trace?.extentMapUrl || !trace.packs?.length || !trace.packUrls?.length) return;
	const doc = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { version: 1, sets: {} };
	const key = trace.presetKey;
	const entry = (doc.sets[key] ??= {});
	entry.extentMap = trace.extentMapUrl;
	const ready = result.firstFrameMs ?? 0;
	const limit = ready + windowMs;
	// demand reads first in first-use order, read-ahead packs after them
	const used = trace.packs.filter((p) => p.first <= limit && trace.packUrls[p.id]);
	const ordered = [...used.filter((p) => !p.ahead), ...used.filter((p) => p.ahead)];
	const urls = ordered.map((p) => trace.packUrls[p.id]);
	entry[mode] = {
		recorded: new Date().toISOString().slice(0, 10),
		windowMs: mode === 'cold' ? Math.round(limit) : windowMs,
		packs: urls.map((u) => relativeTo(trace.extentMapUrl, u)),
		bytes: urls.map((u) => sizes.get(u) ?? 0),
		firstUseMs: ordered.map((p) => Math.max(0, Math.round(p.first - (mode === 'cold' ? 0 : ready)))),
	};
	doc.sets = Object.fromEntries(Object.entries(doc.sets).sort(([a], [b]) => a.localeCompare(b)));
	writeFileSync(file, JSON.stringify(doc, null, '\t') + '\n');
	console.log(`   working set ${key}/${mode}: ${ordered.length} packs, ${(urls.reduce((s, u) => s + (sizes.get(u) ?? 0), 0) / 1048576).toFixed(1)} MB -> ${file}`);
}

const results = [];
for (const name of oses) {
	const cdp = await connect();
	try {
		const net = networkRecorder(cdp);
		await cdp.send('Page.enable');
		await cdp.send('Runtime.enable');
		await cdp.send('Network.enable');
		await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
		await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: noHmr });
		await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
			source: `try{localStorage.${noManifest ? "setItem('vibebox.bootManifest','off')" : "removeItem('vibebox.bootManifest')"}}catch(e){}`,
		});
		if (throttleMbps > 0)
			await cdp.send('Network.emulateNetworkConditions', {
				offline: false,
				latency: 20,
				downloadThroughput: (throttleMbps * 1e6) / 8,
				uploadThroughput: (Math.max(1, throttleMbps / 5) * 1e6) / 8,
			});
		await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
		for (let run = 0; run <= warmRuns; run++) {
			const label = `${name} ${mode} ${run === 0 ? 'cold-cache' : 'warm-cache ' + run}${throttleMbps ? ` @${throttleMbps}Mbps` : ''}`;
			const result = await runOnce(cdp, net, name, label);
			result.cache = run === 0 ? 'cold' : 'warm';
			results.push(result);
			if (run === 0 && workingSetsOut && result.firstFrameMs !== null) mergeWorkingSet(workingSetsOut, result, result.sizes);
			delete result.sizes;
		}
	} finally {
		await cdp.close();
	}
}
console.log('\npreset     cache  first-frame  interactive   MB total  MB assets');
for (const r of results)
	console.log(
		`${r.preset.padEnd(10)} ${r.cache.padEnd(5)} ${String(r.firstFrameMs).padStart(11)} ${String(r.interactiveMs).padStart(12)} ${(r.totalBytes / 1048576).toFixed(1).padStart(10)} ${(r.assetBytes / 1048576).toFixed(1).padStart(10)}`
	);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ base, mode, throttleMbps, windowMs, results }, null, 1));
