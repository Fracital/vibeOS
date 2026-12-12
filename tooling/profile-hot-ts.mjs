// CPU profiles of real vibeOS workloads in headless Chromium, ranked by self time per
// TypeScript function: the input for moving hot code to Rust (docs/HOT_TS_PROFILE.md).
//
// Every target is profiled with the CDP Profiler domain: the page, its frames and every
// worker (VM workers, one Win32 HLE worker per app), attached with Target.setAutoAttach.
// Sampled positions in the served modules map back to src/ lines through the inline source
// maps the dev server emits. The vite HMR socket is stubbed so other agents' edits cannot
// reload the page while it is measured.
//
//   node tooling/profile-hot-ts.mjs --base http://127.0.0.1:4471 --scenario xp-ts \
//     --out DIR [--seconds 20] [--cdp-port 9741] [--interval 200]
//
// Scenarios:
//   xp-ts      Windows XP resumed on the TypeScript engine (guest kernel HLE with the win32k
//              traps): open My Computer, drag its window, scroll, type into Run
//   w98-ts     Windows 98 resumed on the TypeScript engine, the same input
//   resume-xp  the XP resume itself on the TypeScript engine (snapshot download, Brotli
//              decode, restore) up to the first frame
//   hle-apps   the vibeOS desktop with Win32 HLE Notepad, Paint and Pinball (one worker
//              each): typing, drawing, dragging
//   desktop    the vibeOS desktop with Thunar open on a VM disk
//
// Writes DIR/<scenario>.json (ranking) and DIR/<scenario>-<n>.cpuprofile (one per target).
// Chromium's profile directory goes under VIBEOS_CHROME_PROFILE_DIR (default /tmp) and is
// deleted at the end. Run under /home/dev/.cache/vibeos-coord/slot browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import { chromePath, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : fallback;
};
const base = option('--base', 'http://127.0.0.1:4471').replace(/\/$/, '');
const scenario = option('--scenario', 'xp-ts');
const out = option('--out', '/tmp/hot-ts');
const seconds = Number(option('--seconds', '20'));
const cdpPort = Number(option('--cdp-port', '9741'));
const interval = Number(option('--interval', '200'));
const engineOpt = option('--engine', 'ts');
const query = option('--query', '');
if (cdpPort === 9357) throw Error('CDP port 9357 is reserved');
fs.mkdirSync(out, { recursive: true });

const noHmr = `(()=>{const W=window.WebSocket;if(!W)return;window.WebSocket=function(u,p){const l=[].concat(p||[]).map(String);if(l.includes('vite-hmr')||l.includes('vite-ping')||/[?&]token=/.test(String(u))){return Object.assign(new EventTarget(),{readyState:0,send(){},close(){},url:String(u)});}return new W(u,p);};window.WebSocket.prototype=W.prototype;Object.assign(window.WebSocket,{CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3});try{localStorage.setItem('vibeos.welcome.showOnBoot.v1','false');}catch{}})()`;

async function connect() {
	const parent = process.env.VIBEOS_CHROME_PROFILE_DIR ?? os.tmpdir();
	fs.mkdirSync(parent, { recursive: true });
	const profile = fs.mkdtempSync(path.join(parent, 'vibeos-hot-ts-'));
	const child = spawn(
		chromePath,
		[
			'--headless=new',
			`--remote-debugging-port=${cdpPort}`,
			`--user-data-dir=${profile}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--enable-unsafe-swiftshader',
			'--window-size=1600,1000',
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
		fs.rmSync(profile, { recursive: true, force: true });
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
			const { ok, fail, timer } = pending.get(message.id);
			clearTimeout(timer);
			pending.delete(message.id);
			if (message.error) fail(Error(JSON.stringify(message.error)));
			else ok(message.result);
			return;
		}
		for (const listener of listeners) listener(message);
	};
	const send = (method, params = {}, sessionId, timeout = 120000) =>
		new Promise((ok, fail) => {
			const id = ++serial;
			const timer = setTimeout(() => {
				pending.delete(id);
				fail(Error(`CDP ${method} timed out`));
			}, timeout);
			pending.set(id, { ok, fail, timer });
			socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
		});
	return {
		send,
		listeners,
		async close() {
			socket.close();
			child.kill('SIGTERM');
			await pause(800);
			child.kill('SIGKILL');
			fs.rmSync(profile, { recursive: true, force: true });
		},
	};
}

const cdp = await connect();
// every target with a JS heap: '' is the page itself
const sessions = new Map([['', { type: 'page', url: base }]]);
let profiling = false;
const startProfiler = async (sid) => {
	await cdp.send('Profiler.enable', {}, sid || undefined).catch(() => {});
	await cdp.send('Profiler.setSamplingInterval', { interval }, sid || undefined).catch(() => {});
	await cdp.send('Profiler.start', {}, sid || undefined).catch(() => {});
};
cdp.listeners.add(async (message) => {
	if (message.method === 'Target.detachedFromTarget') {
		const s = sessions.get(message.params.sessionId);
		if (s) s.detached = true;
		return;
	}
	if (message.method !== 'Target.attachedToTarget') return;
	const { sessionId, targetInfo } = message.params;
	sessions.set(sessionId, { type: targetInfo.type, url: targetInfo.url });
	try {
		if (targetInfo.type === 'iframe') {
			await cdp.send('Page.enable', {}, sessionId).catch(() => {});
			await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: noHmr }, sessionId).catch(() => {});
		}
		await cdp.send('Runtime.enable', {}, sessionId).catch(() => {});
		await cdp
			.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId)
			.catch(() => {});
		await cdp.send('Profiler.enable', {}, sessionId).catch(() => {});
		await cdp.send('Profiler.setSamplingInterval', { interval }, sessionId).catch(() => {});
		if (profiling) await cdp.send('Profiler.start', {}, sessionId).catch(() => {});
	} finally {
		await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => {});
	}
});
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: noHmr });
await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval });

const evaluate = async (expression, timeout = 120000) => {
	const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, undefined, timeout);
	if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
	return r.result.value;
};
const waitFor = async (expression, label, timeout = 120000) => {
	const end = Date.now() + timeout;
	for (;;) {
		const v = await evaluate(expression).catch((e) => null);
		if (v) return v;
		if (Date.now() > end) throw Error(`timed out waiting for ${label}`);
		await pause(250);
	}
};
const mouse = (type, x, y, buttons = 0, clickCount = 1) =>
	cdp.send('Input.dispatchMouseEvent', {
		type,
		x,
		y,
		button: type === 'mouseMoved' ? (buttons ? 'left' : 'none') : 'left',
		buttons,
		clickCount,
	});
const click = async (x, y, count = 1) => {
	await mouse('mouseMoved', x, y);
	for (let c = 1; c <= count; c++) {
		await mouse('mousePressed', x, y, 1, c);
		await pause(40);
		await mouse('mouseReleased', x, y, 0, c);
		await pause(60);
	}
};
const drag = async (x0, y0, x1, y1, steps = 60) => {
	await mouse('mouseMoved', x0, y0);
	await mouse('mousePressed', x0, y0, 1);
	for (let i = 1; i <= steps; i++) {
		await mouse('mouseMoved', x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps, 1);
		await pause(16);
	}
	await mouse('mouseReleased', x1, y1, 0);
};
const keyCodes = { Enter: 13, Escape: 27, Backspace: 8, Tab: 9 };
const typeText = async (text, gap = 60) => {
	for (const ch of text) {
		const named = ch === '\r' ? 'Enter' : null;
		const key = named ?? ch;
		const vk = named ? keyCodes[named] : ch.toUpperCase().charCodeAt(0);
		const code = named ?? (/[a-z]/i.test(ch) ? 'Key' + ch.toUpperCase() : /[0-9]/.test(ch) ? 'Digit' + ch : ch === ' ' ? 'Space' : '');
		await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, text: named === 'Enter' ? '\r' : ch, windowsVirtualKeyCode: vk });
		await pause(20);
		await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
		await pause(gap);
	}
};
const wheel = async (x, y, deltaY, times = 10) => {
	for (let i = 0; i < times; i++) {
		await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
		await pause(80);
	}
};
const shot = async (name) => {
	const s = await cdp.send('Page.captureScreenshot', { format: 'png' });
	fs.writeFileSync(path.join(out, `${scenario}-${name}.png`), Buffer.from(s.data, 'base64'));
};

const vmStart = (preset, engine) => `(async()=>{
	const {vibeBoxStore}=await import('/src/dom/vibebox/model.ts');
	const bridge=await import('/src/dom/vibebox/vibeDosBridge.ts');
	const cfg=vibeBoxStore.resolveVm(${JSON.stringify(preset)});
	if(!cfg)return 'no preset';
	cfg.vibeDosEngine=${JSON.stringify(engine)};
	const div=document.createElement('div');
	div.style.cssText='position:fixed;left:0;top:0;width:1024px;height:768px;background:#000';
	document.body.replaceChildren(div);
	const bench=window.__bench={t0:performance.now(),ready:null,errors:[],screen:null};
	const session=new bridge.VibeDosSession(cfg);
	window.__benchSession=session;
	session.start(div,{
		onReady:()=>{if(bench.ready===null)bench.ready=performance.now();},
		onError:(m)=>bench.errors.push(String(m)),
		onScreenSize:(w,h,g)=>{bench.screen={w,h,g};},
	},{cold:false}).catch((e)=>bench.errors.push(String(e)));
	return cfg.presetKey+' '+(cfg.vibeDosEngine||'');
})()`;

const openVmPage = async (preset) => {
	await cdp.send('Page.navigate', { url: `${base}/__hot-ts-profile${query ? '?' + query : ''}` });
	await waitFor(`document.readyState==='complete'`, 'page load', 60000);
	let started = null;
	for (let attempt = 0; started === null; attempt++) {
		try {
			started = await evaluate(vmStart(preset, engineOpt));
		} catch (err) {
			if (attempt >= 10) throw err;
			console.log(`start failed (${String(err.message).split('\n')[0]}), retrying in 10 s`);
			await pause(10000);
			await cdp.send('Page.navigate', { url: `${base}/__hot-ts-profile?retry=${attempt}` });
			await pause(1500);
		}
	}
	console.log('started', started);
	return started;
};
const waitVmReady = async () => {
	const t = await waitFor(
		`(()=>{const b=window.__bench;if(!b)return null;if(b.errors.length)return 'error: '+b.errors.join('; ');return b.ready?Math.round(b.ready-b.t0):null;})()`,
		'first frame',
		300000
	);
	if (typeof t === 'string') throw Error(t);
	console.log('first frame after', t, 'ms');
	return t;
};

// the guest screen is scaled into the largest canvas; F(fx, fy) is a point at that fraction of it
const guestRect = () =>
	evaluate(`(()=>{let best=null,area=0;const scan=(doc,ox,oy)=>{for(const c of doc.querySelectorAll('canvas')){const r=c.getBoundingClientRect();if(r.width*r.height>area){area=r.width*r.height;best={l:ox+r.left,t:oy+r.top,w:r.width,h:r.height};}}for(const f of doc.querySelectorAll('iframe')){try{const r=f.getBoundingClientRect();if(f.contentDocument)scan(f.contentDocument,ox+r.left,oy+r.top);}catch{}}};scan(document,0,0);if(best)return best;const W=innerWidth,H=innerHeight,w=Math.min(W,H*4/3),h=w*3/4;return {l:(W-w)/2,t:(H-h)/2,w,h,guessed:true};})()`);
const key = async (keyName, code, vk, text) => {
	await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: keyName, code, windowsVirtualKeyCode: vk, ...(text ? { text } : {}) });
	await pause(30);
	await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk });
	await pause(60);
};

// guest input on a resumed Windows desktop: My Computer opened and dragged, Notepad from Run,
// typing into it, wheel scrolling. Positions are fractions of the guest screen (XP and 98 put
// these windows in about the same places at 1024x768 and 800x600).
const windowsInput = async (label) => {
	const r = await guestRect();
	console.log('guest rect', JSON.stringify(r));
	const F = (fx, fy) => [r.l + fx * r.w, r.t + fy * r.h];
	await shot(`${label}-before`);
	await click(...F(0.04, 0.04));
	await pause(500);
	await key('Enter', 'Enter', 13, '\r');
	await pause(5000);
	await shot(`${label}-mycomputer`);
	await click(...F(0.025, 0.978));
	await pause(800);
	await key('r', 'KeyR', 82, 'r');
	await pause(800);
	await key('Enter', 'Enter', 13, '\r');
	await pause(2500);
	await typeText('notepad\r', 50);
	await pause(4000);
	await shot(`${label}-notepad`);
	const end = Date.now() + seconds * 1000;
	let round = 0;
	while (Date.now() < end) {
		await typeText('the quick brown fox jumps over the lazy dog 0123456789\r', 25);
		await drag(...F(0.3, 0.115), ...F(0.5, 0.3), 50);
		await drag(...F(0.5, 0.3), ...F(0.3, 0.115), 50);
		await wheel(...F(0.4, 0.5), 120, 6);
		await wheel(...F(0.4, 0.5), -120, 6);
		if (round++ === 0) await shot(`${label}-round`);
	}
	await shot(`${label}-after`);
};

const desktopReady = async () => {
	await cdp.send('Page.navigate', { url: `${base}/${query ? '?' + query : ''}` });
	await waitFor('!!window.vibeosApps && !!document.querySelector(".vo-panel")', 'desktop', 180000);
	await pause(3000);
};
const launchApp = (appId) => `(async () => {
	const before = new Set(document.querySelectorAll('.vo-win32-runner'));
	const t0 = performance.now();
	window.vibeosApps.open(${JSON.stringify(appId)});
	return await new Promise((resolve) => {
		const check = () => {
			const roots = [...document.querySelectorAll('.vo-win32-runner')].filter((r) => !before.has(r));
			for (const r of roots) {
				const w = [...r.querySelectorAll('.w32-window')].find((n) => n.getClientRects().length && n.offsetWidth > 20);
				if (w) return resolve(Math.round(performance.now() - t0));
			}
			if (performance.now() - t0 > 60000) return resolve(null);
			requestAnimationFrame(check);
		};
		check();
	});
})()`;
const centerOf = (selector) =>
	evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,l:r.left,t:r.top,w:r.width,h:r.height};})()`);

const scenarios = {
	async 'xp-ts'(measure) {
		await openVmPage('winxp');
		await waitVmReady();
		await pause(8000);
		await measure(() => windowsInput('xp'));
	},
	async 'w98-ts'(measure) {
		await openVmPage('win98');
		await waitVmReady();
		await pause(8000);
		await measure(() => windowsInput('w98'));
	},
	async 'resume-xp'(measure) {
		await cdp.send('Page.navigate', { url: `${base}/__hot-ts-profile` });
		await waitFor(`document.readyState==='complete'`, 'page load', 60000);
		await measure(async () => {
			await openVmPage('winxp');
			await waitVmReady();
			await pause(3000);
		});
	},
	async 'hle-apps'(measure) {
		await desktopReady();
		const apps = ['win2k-notepad', 'winxp-mspaint', 'winxp-pinball'];
		await measure(async () => {
			for (const app of apps) console.log(app, 'first window', await evaluate(launchApp(app), 90000));
			await pause(2000);
			await shot('opened');
			const end = Date.now() + seconds * 1000;
			while (Date.now() < end) {
				const edit = await centerOf('[data-app-id="win2k-notepad"] textarea');
				if (edit) {
					await click(edit.x, edit.y);
					await typeText('the quick brown fox jumps over the lazy dog\r', 30);
				}
				const paint = await centerOf('[data-app-id="winxp-mspaint"] .w32-window canvas');
				if (paint) {
					await drag(paint.l + paint.w * 0.3, paint.t + paint.h * 0.3, paint.l + paint.w * 0.7, paint.t + paint.h * 0.6, 40);
					await drag(paint.l + paint.w * 0.6, paint.t + paint.h * 0.2, paint.l + paint.w * 0.35, paint.t + paint.h * 0.7, 40);
				}
				for (const app of apps) {
					const bar = await centerOf(`[data-app-id="${app}"] .vo-titlebar`);
					if (bar) {
						await drag(bar.x, bar.y, bar.x + 120, bar.y + 60, 30);
						await drag(bar.x + 120, bar.y + 60, bar.x, bar.y, 30);
					}
				}
			}
			await shot('after');
		});
	},
	async desktop(measure) {
		await desktopReady();
		await measure(async () => {
			const opened = await evaluate(`(async()=>{const dir='/mnt/vm/vibedos-winxp';try{if(await window.vibeosApps.launch('thunar',[dir]))return 'launch thunar';}catch(e){}try{return window.vibeosApps.open('file-manager',[dir])?'open file-manager':'not opened';}catch(e){return String(e);}})()`);
			console.log('thunar', opened);
			await pause(6000);
			await shot('thunar');
			const end = Date.now() + seconds * 1000;
			while (Date.now() < end) {
				const w = await centerOf('.vo-window:last-of-type');
				if (w) {
					await wheel(w.x, w.y, 120, 6);
					await wheel(w.x, w.y, -120, 6);
					await drag(w.x, w.t + 12, w.x + 100, w.t + 80, 30);
					await drag(w.x + 100, w.t + 80, w.x, w.t + 12, 30);
				} else await pause(500);
			}
			await shot('after');
		});
	},
};

// self time per function, summed over every target, with src/ positions from the source maps
const maps = new Map();
const sourceMapOf = async (url) => {
	if (maps.has(url)) return maps.get(url);
	let map = null;
	try {
		if (/^https?:\/\/(localhost|127\.0\.0\.1):\d+\//.test(url)) {
			const text = await (await fetch(base + '/' + srcPathRaw(url))).text();
			const m = text.match(/\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,([A-Za-z0-9+/=]+)\s*$/);
			if (m) map = new TraceMap(JSON.parse(Buffer.from(m[1], 'base64').toString('utf8')));
		}
	} catch {
		map = null;
	}
	maps.set(url, map);
	return map;
};
const srcPathRaw = (url) => url.replace(/^https?:\/\/(localhost|127\.0\.0\.1):\d+\//, '');
const srcPath = (url) => url.replace(/^https?:\/\/(localhost|127\.0\.0\.1):\d+/, '').replace(/\?.*$/, '').replace(/^\/@fs\/home\/dev\/src\/vibeos\//, '').replace(/^\//, '');

async function rank(profiles) {
	const self = new Map();
	let total = 0;
	for (const { profile, target } of profiles) {
		const byId = new Map(profile.nodes.map((n) => [n.id, n]));
		const deltas = profile.timeDeltas;
		for (let i = 0; i < profile.samples.length; i++) {
			const ms = (deltas[i + 1] ?? 0) / 1000;
			const node = byId.get(profile.samples[i]);
			let cf = node.callFrame;
			// every guest block the wasm JITs emit is its own module: count them as one row
			if (cf.url.startsWith('wasm://')) cf = { functionName: '(emitted wasm: guest JIT blocks and wasm modules)', url: '', lineNumber: -1, columnNumber: -1 };
			const key = `${cf.functionName}|${cf.url}|${cf.lineNumber}|${cf.columnNumber}`;
			let row = self.get(key);
			if (!row) self.set(key, (row = { cf, ms: 0, targets: new Set() }));
			row.ms += ms;
			row.targets.add(target);
			total += ms;
		}
	}
	const busy = [...self.values()].filter((r) => !['(idle)', '(program)', '(garbage collector)', '(root)'].includes(r.cf.functionName));
	const busyTotal = busy.reduce((s, r) => s + r.ms, 0);
	const rows = [];
	for (const r of busy.sort((a, b) => b.ms - a.ms).slice(0, 80)) {
		let file = srcPath(r.cf.url) || '(native)';
		let line = r.cf.lineNumber + 1;
		const map = r.cf.url ? await sourceMapOf(r.cf.url) : null;
		if (map) {
			const pos = originalPositionFor(map, { line: r.cf.lineNumber + 1, column: Math.max(0, r.cf.columnNumber) });
			if (pos.line != null) line = pos.line;
		}
		rows.push({
			fn: r.cf.functionName || '(anonymous)',
			file,
			line,
			selfMs: Math.round(r.ms * 10) / 10,
			share: Math.round((r.ms / busyTotal) * 1000) / 10,
			targets: [...r.targets],
		});
	}
	const special = Object.fromEntries(
		[...self.values()].filter((r) => r.cf.functionName.startsWith('(')).map((r) => [r.cf.functionName, Math.round(r.ms)])
	);
	return { totalMs: Math.round(total), busyMs: Math.round(busyTotal), special, rows };
}

const result = { scenario, base, seconds, interval, load: os.loadavg(), started: new Date().toISOString() };
try {
	await scenarios[scenario](async (body) => {
		profiling = true;
		const live = [...sessions.entries()].filter(([, s]) => !s.detached).map(([sid]) => sid);
		await Promise.all(live.map((sid) => startProfiler(sid)));
		const t0 = Date.now();
		try {
			await body();
		} finally {
			result.wallMs = Date.now() - t0;
			profiling = false;
			const profiles = [];
			let n = 0;
			for (const [sid, s] of sessions) {
				if (s.detached) continue;
				const r = await cdp.send('Profiler.stop', {}, sid || undefined, 60000).catch(() => null);
				if (!r?.profile) continue;
				const target = `${s.type}:${srcPath(s.url).slice(0, 80)}`;
				fs.writeFileSync(path.join(out, `${scenario}-${n++}.cpuprofile`), JSON.stringify(r.profile));
				profiles.push({ profile: r.profile, target });
			}
			result.targets = profiles.map((p) => p.target);
			Object.assign(result, await rank(profiles));
		}
	});
} finally {
	result.loadEnd = os.loadavg();
	fs.writeFileSync(path.join(out, `${scenario}.json`), JSON.stringify(result, null, 2));
	await evaluate('window.__benchSession&&window.__benchSession.destroy()').catch(() => {});
	await cdp.close();
}
console.log(`busy ${result.busyMs} ms of ${result.totalMs} ms sampled, load ${result.load?.map((l) => l.toFixed(1)).join(' ')}`);
for (const r of (result.rows ?? []).slice(0, 30)) console.log(`${String(r.selfMs).padStart(9)} ${String(r.share).padStart(5)}%  ${r.fn}  ${r.file}:${r.line}`);
