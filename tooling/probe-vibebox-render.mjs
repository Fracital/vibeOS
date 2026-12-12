// vibeBox display performance per engine: resumes one vibeDOS preset per run in a headless Chromium,
// on the Rust engine (VibeRustSession, tiles converted by vibe-core in a Worker) or the TS engine
// (VibeDosSession), and samples host and guest frame rates, ms per frame, guest MIPS and what the
// screen shows. The page is a 404 path of a running dev server with the Vite HMR socket stubbed, so
// the desktop shell and hot reloads stay out of the numbers.
//
//   node tooling/probe-vibebox-render.mjs --base http://127.0.0.1:4471
//     [--os msdos,win31,winxp] [--engine rust,ts,rust-single,rust-1t] [--rounds 3] [--warm 8] [--seconds 10]
//     [--size 1024x768] [--json out.json] [--shots DIR] [--cdp-port 9714] [--repaint]
//
// Rounds rotate the order of (os, engine) pairs so neither engine always runs first or on a
// warmer cache; each pair runs in a fresh page of one browser. Every sample records the load
// average. During the sample the host mouse circles over the screen (30 Hz). Per run:
//   hostFps    page requestAnimationFrame callbacks per second (main thread responsiveness)
//   frames/s   Rust: frames with changed tiles painted per second; TS: GPU uploads per second
//   paintMs    Rust: mean ms to put one frame's tiles on the canvases (main thread)
//   convertMs  Rust: mean ms in the machine Worker for present + convert + copy per frame
//   mips       guest instructions per second
//   engine     which engine ran it (a Rust run can fall back to TS) and the tile threads
//   bench      Rust: ms per full screen on the tile path (8 or 1 threads) and the old full-frame path
//   lit        share of non-black pixels in a screenshot after the warmup (0 is a black screen)
// Run under /home/dev/.cache/vibeos-coord/slot browser.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodePng, launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : fallback;
};
const base = option('--base', 'http://127.0.0.1:4471');
const oses = option('--os', 'msdos,win31,winxp').split(',').filter(Boolean);
const engines = option('--engine', 'rust,ts').split(',').filter(Boolean);
const rounds = Number(option('--rounds', '3'));
const warmMs = Number(option('--warm', '8')) * 1000;
const sampleMs = Number(option('--seconds', '10')) * 1000;
const [width, height] = option('--size', '1024x768').split('x').map(Number);
const jsonOut = option('--json', null);
const shots = option('--shots', null);
const cdpPort = Number(option('--cdp-port', '9714'));
// rust-single: the Rust engine with the per-window canvases off (the single screen canvas);
// rust-1t: one tile thread instead of the pool
const windowsOff = (engine) => engine === 'rust-single';
const oneThread = (engine) => engine === 'rust-1t';
// --repaint: the page asks for a full repaint every 100 ms while sampling, so every engine variant
// converts and paints whole screens (an idle desktop changes no tile and measures nothing)
const repaint = args.includes('--repaint');
const readyTimeoutMs = Number(option('--ready-timeout', '180')) * 1000;

const presetKey = (o) => (o.startsWith('vibedos-') ? o : `vibedos-${o}`);

const startScript = (preset, engine) => `(async()=>{
	const {vibeBoxStore}=await import('/src/dom/vibebox/model.ts');
	const cfg=vibeBoxStore.resolveVm(${JSON.stringify(preset)});
	if(!cfg)return 'no preset';
	const screen=document.createElement('div');
	screen.className='vibebox-screen';
	screen.tabIndex=0;
	screen.style.cssText='position:fixed;left:0;top:0;width:${width}px;height:${height}px;background:#000;overflow:hidden';
	const canvas=document.createElement('canvas');
	canvas.className='vibebox-canvas';
	canvas.style.cssText='display:block;width:100%;height:100%;image-rendering:pixelated';
	screen.append(canvas);
	document.body.replaceChildren(screen);
	const b=window.__probe={t0:performance.now(),ready:null,errors:[],progress:[],raf:0,console:[]};
	const tick=()=>{b.raf++;requestAnimationFrame(tick);};
	requestAnimationFrame(tick);
	let session;
	if(${oneThread(engine)})globalThis.__vibeRustPoolThreads=1;
	if(${JSON.stringify(engine)}.startsWith('rust')){
		const m=await import('/src/dom/vibebox/vibeRustEngine.ts');
		session=new m.VibeRustSession(cfg);
	}else{
		const m=await import('/src/dom/vibebox/vibeDosBridge.ts');
		session=new m.VibeDosSession(cfg);
	}
	window.__probeSession=session;
	if(${windowsOff(engine)})session.setGuestWindowCanvases(false);
	session.start(screen,{
		onReady:()=>{if(b.ready===null)b.ready=performance.now()-b.t0;},
		onError:(e)=>b.errors.push(String(e)),
		onProgress:(l,f)=>b.progress.push([Math.round(performance.now()-b.t0),l,f]),
		onScreenSize:(w,h)=>{b.screen=[w,h];},
	}).catch((e)=>b.errors.push(String(e)));
	return cfg.presetKey;
})()`;

const sampleScript = `(()=>{
	const s=window.__probeSession,b=window.__probe;
	const rust=s&&s.getRenderStats&&s.getActiveEngine&&s.getActiveEngine()==='rust';
	// a Rust session that fell back keeps the TS session in its private fb field
	const inner=s&&s.fb?s.fb:s;
	const ts=rust?null:(inner&&inner.getGpuInfo?inner:null);
	const st=rust?s.getRenderStats():null;
	return {
		t:performance.now(),raf:b.raf,
		insns:s?s.getInstructionCounter():0,
		engine:rust?'rust':'ts',
		painted:rust?s.getPaintedFrames():(ts&&ts.getGuestFrameCounter?ts.getGuestFrameCounter():0),
		uploads:ts&&ts.getGpuInfo()?ts.getGpuInfo().uploadsPerSec:null,
		render:st?st.render:null,paintMs:st?st.paintMs:null,windows:st?st.guestWindows:0,
		packs:st?st.streamedPacks:0,
		screen:b.screen||null,
	};
})()`;

// moves the host mouse in a circle over the screen at about 30 Hz for `ms`, so the guest redraws its
// cursor and both engines have frames to convert and present (an idle desktop sends none)
const wiggle = async (page, ms) => {
	const end = Date.now() + ms;
	let step = 0;
	await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: width / 2, y: height / 2 });
	while (Date.now() < end) {
		const t = step++ / 15;
		const x = Math.round(width / 2 + Math.cos(t) * width * 0.3);
		const y = Math.round(height / 2 + Math.sin(t) * height * 0.3);
		await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }).catch(() => {});
		await pause(33);
	}
};

const loadavg = () => os.loadavg().map((v) => +v.toFixed(2));

const litShare = (png) => {
	const img = decodePng(png);
	let lit = 0;
	const n = img.width * img.height;
	for (let i = 0; i < n; i++) {
		const o = i * 4;
		if (img.data[o] + img.data[o + 1] + img.data[o + 2] > 24) lit++;
	}
	return +(lit / n).toFixed(3);
};

const runOne = async (endpoint, preset, engine, round) => {
	const page = await openPage(endpoint, { width, height });
	// the Vite client stays loaded (every module imports it) but its HMR socket never opens, so an
	// edit elsewhere in the tree cannot reload the page mid-measurement
	await page.send('Page.addScriptToEvaluateOnNewDocument', {
		source: `(()=>{const W=WebSocket;window.WebSocket=function(u,p){const list=[].concat(p||[]);if(list.includes('vite-hmr')||list.includes('vite-ping'))return Object.assign(new EventTarget(),{readyState:0,send(){},close(){}});return new W(u,p);};window.WebSocket.prototype=W.prototype;Object.assign(window.WebSocket,{CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3});})();`,
	});
	const url = `${base}/__vibebox-render-probe-${Date.now()}`;
	await page.goto(url);
	await page.waitFor('document.readyState', 'page load', 30000, (v) => v === 'complete');
	const isolated = await page.eval('self.crossOriginIsolated');
	const started = await page.eval(startScript(preset, engine));
	const result = { os: preset, engine, round, isolated, started, load: [loadavg()] };
	if (started === 'no preset') return { ...result, error: 'no preset' };
	try {
		await page.waitFor('window.__probe.ready!==null||window.__probe.errors.length>0', 'ready', readyTimeoutMs, Boolean);
	} catch (err) {
		result.error = String(err);
	}
	const probe = await page.eval('({ready:window.__probe.ready,errors:window.__probe.errors,progress:window.__probe.progress.slice(-3)})');
	Object.assign(result, probe);
	if (result.ready == null) {
		result.console = page.console.filter((l) => /vibeDOS|error/i.test(l)).slice(-8);
		await page.eval('window.__probeSession&&window.__probeSession.destroy()').catch(() => {});
		await page.send('Page.close').catch(() => {});
		return result;
	}
	await pause(warmMs);
	const a = await page.eval(sampleScript);
	if (repaint) await page.eval(`window.__repaint=setInterval(()=>{const s=window.__probeSession;if(s&&s.getActiveEngine&&s.getActiveEngine()==='rust')s.send({type:'invalidate'});},100)`);
	await wiggle(page, sampleMs);
	const b = await page.eval(sampleScript);
	if (repaint) await page.eval('clearInterval(window.__repaint)');
	if (b.engine === 'rust') result.bench = await page.eval('window.__probeSession.benchConversion(30)').catch((e) => String(e));
	result.load.push(loadavg());
	const secs = (b.t - a.t) / 1000;
	result.engineUsed = b.engine;
	result.hostFps = +((b.raf - a.raf) / secs).toFixed(1);
	result.framesPerSec = b.engine === 'rust' ? +((b.painted - a.painted) / secs).toFixed(1) : b.uploads;
	result.guestFramesPerSec = +((b.painted - a.painted) / secs).toFixed(1);
	result.mips = +((b.insns - a.insns) / secs / 1e6).toFixed(1);
	if (b.render) {
		result.threads = b.render.threads;
		result.convertMs = +b.render.convertMs.toFixed(3);
		result.tilesPerFrame = b.render.frames ? +(b.render.tiles / b.render.frames).toFixed(1) : 0;
		result.paintMs = +b.paintMs.toFixed(3);
		result.guestWindows = b.windows;
		result.packs = b.packs;
	}
	result.screen = b.screen;
	const shot = await page.send('Page.captureScreenshot', { format: 'png' });
	const png = Buffer.from(shot.data, 'base64');
	result.lit = litShare(png);
	if (shots) {
		fs.mkdirSync(shots, { recursive: true });
		fs.writeFileSync(path.join(shots, `${preset}-${engine}-r${round}.png`), png);
	}
	result.console = page.console.filter((l) => /vibeDOS RS/.test(l)).slice(-4);
	await page.eval('window.__probeSession&&window.__probeSession.destroy()').catch(() => {});
	await page.send('Page.close').catch(() => {});
	return result;
};

const browser = await launchBrowser(cdpPort, 'vibebox-render');
const results = [];
try {
	const pairs = oses.flatMap((o) => engines.map((e) => [presetKey(o), e]));
	for (let r = 0; r < rounds; r++) {
		const order = pairs.map((_, i) => pairs[(i + r) % pairs.length]);
		for (const [preset, engine] of order) {
			// one failed run (a dev server reload, a page crash) is recorded and the rounds go on
			const res = await runOne(browser.endpoint, preset, engine, r).catch((err) => ({ os: preset, engine, round: r, error: String(err) }));
			results.push(res);
			console.log(JSON.stringify(res));
		}
	}
} finally {
	await browser.close();
}
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results, null, '\t'));
