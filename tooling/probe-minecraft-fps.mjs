#!/usr/bin/env node
// Minecraft 1.12.2 frame rate in headless Chromium: opens the game from the app registry, waits
// for the first frame, reads globalThis.__vibeosJavaStats (src/dom/javaRunner.ts) and reports the
// engine (rust or ts, and why it fell back), time to first frame and fps over a window of frames.
// With --world it then clicks Singleplayer, Create New World and Create New World and measures
// again in game. Run it through /home/dev/.cache/vibeos-coord/slot browser.
//
// Usage: node tooling/probe-minecraft-fps.mjs [base url] [--engine=rust|ts] [--world]
//   [--cdp-port=9491] [--shot=dir] [--menu-frames=200] [--world-frames=200]

import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const base = (args.find((a) => !a.startsWith('--')) ?? 'http://127.0.0.1:4321/').replace(/\/?$/, '/');
const engine = argValue('engine', 'rust');
const cdpPort = Number(argValue('cdp-port', '9491'));
const shotDir = argValue('shot', '');
const menuFrames = Number(argValue('menu-frames', '200'));
const worldFrames = Number(argValue('world-frames', '200'));
const world = args.includes('--world');

// a vite HMR reload mid-run would void the measurement
const init = `(() => {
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
	try {
		localStorage.setItem('vibeos.welcome.showOnBoot.v1', 'false');
		localStorage.setItem('vibeos.java.engine', ${JSON.stringify(engine)});
	} catch {}
})();`;

const stats = () => 'JSON.stringify(globalThis.__vibeosJavaStats ?? null)';

async function measure(page, frames, label, timeout) {
	const start = JSON.parse(await page.eval(stats()));
	const t0 = Date.now();
	const target = start.frameCount + frames;
	await page.waitFor(`(globalThis.__vibeosJavaStats?.frameCount ?? 0) >= ${target}`, `${label} frames`, timeout);
	const end = JSON.parse(await page.eval(stats()));
	const sec = (end.ms - start.ms) / 1000;
	return { label, frames: end.frameCount - start.frameCount, seconds: +sec.toFixed(2), fps: +((end.frameCount - start.frameCount) / sec).toFixed(1), wallMs: Date.now() - t0 };
}

// a click on a Minecraft GUI point given in scaled GUI units by a function of the scaled size
// (bit.class: the auto scale grows while width/(s+1) >= 320 and height/(s+1) >= 240)
async function clickGui(page, where) {
	const c = await page.eval(`(()=>{const cs=[...document.querySelectorAll('canvas[tabindex="0"]')].filter(c=>c.getClientRects().length);cs.sort((a,b)=>b.clientWidth*b.clientHeight-a.clientWidth*a.clientHeight);const c=cs[0];if(!c)return null;const r=c.getBoundingClientRect();return {left:r.left,top:r.top,cw:r.width,ch:r.height,w:c.width,h:c.height};})()`);
	if (!c) throw Error('no game canvas');
	let s = 1;
	while (c.w / (s + 1) >= 320 && c.h / (s + 1) >= 240) s++;
	const [gx, gy] = where(Math.ceil(c.w / s), Math.ceil(c.h / s));
	const x = c.left + (gx * s * c.cw) / c.w;
	const y = c.top + (gy * s * c.ch) / c.h;
	console.error('click', gx, gy, 'scale', s, Math.round(x), Math.round(y));
	await page.click(x, y);
}

const browser = await launchBrowser(cdpPort, 'mcfps');
const out = { engine, base, browser: browser.version };
try {
	const page = await openPage(browser.endpoint, { width: 1280, height: 800 });
	await page.send('Page.addScriptToEvaluateOnNewDocument', { source: init });
	await page.goto(base);
	await page.waitFor('!!window.vibeosApps && !!document.querySelector(".vo-panel")', 'desktop', 180000);
	out.renderer = await page.eval(`(()=>{const c=document.createElement('canvas').getContext('webgl2');const d=c&&c.getExtension('WEBGL_debug_renderer_info');return d?c.getParameter(d.UNMASKED_RENDERER_WEBGL):String(!!c);})()`);
	await pause(2000);
	await page.eval(`window.vibeosApps.open('game-minecraft-1122')`);
	await page.waitFor('(globalThis.__vibeosJavaStats?.frameCount ?? 0) > 0', 'first frame', 600000);
	const first = JSON.parse(await page.eval(stats()));
	out.firstFrameMs = Math.round(first.firstFrameMs);
	out.engineUsed = first.engine;
	out.fallback = first.fallback ?? null;
	// the menu's first frames include resource loading; skip to the settled title screen
	await page.waitFor('(globalThis.__vibeosJavaStats?.frameCount ?? 0) > 120', 'menu settle', 600000);
	out.menu = await measure(page, menuFrames, 'menu', 600000);
	if (shotDir) await page.screenshot(`${shotDir}/mc-menu-${engine}.png`);
	if (world) {
		// GuiMainMenu Singleplayer: (w/2, h/4 + 48), 20 px tall
		await clickGui(page, (w, h) => [w / 2, h / 4 + 58]);
		await pause(3000);
		if (shotDir) await page.screenshot(`${shotDir}/mc-after-click1-${engine}.png`);
		// GuiWorldSelection Create New World: (w/2 + 4 .. + 154, h - 52)
		await clickGui(page, (w, h) => [w / 2 + 79, h - 42]);
		await pause(3000);
		// GuiCreateWorld Create New World: (w/2 - 155 .. - 5, h - 28)
		await clickGui(page, (w, h) => [w / 2 - 80, h - 18]);
		// world generation, then the in-game screen
		await page.waitFor(`(globalThis.__vibeosJavaStats?.frameCount ?? 0) > ${out.menu ? 0 : 0}`, 'world', 1000);
		await pause(60000);
		out.world = await measure(page, worldFrames, 'world', 1800000);
		if (shotDir) await page.screenshot(`${shotDir}/mc-world-${engine}.png`);
	}
	out.final = JSON.parse(await page.eval(stats()));
	out.errors = page.errors.slice(0, 10);
	out.console = page.console.filter((l) => /Rust JVM|vibeDOS JVM|Minecraft|mcAssets|[Ss]ound/.test(l)).slice(-25);
	await page.close();
} catch (err) {
	out.error = String(err?.message ?? err);
} finally {
	await browser.close();
}
console.log(JSON.stringify(out, null, 2));
