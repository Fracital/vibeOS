// vibeBox view modes on both engines, through the real desktop: opens the vibeBox Manager, starts a
// preset from its row on the chosen engine, and steps the runtime window through windowed, scaled,
// full-screen and seamless mode with the Host key shortcuts (Host+C, Host+F, Host+L), taking a
// screenshot in each and recording the session's display state (guest size, cursor, guest window
// canvases, seamless canvas). Confirmation dialogs are pre-acknowledged in localStorage.
//
//   node tooling/probe-vibebox-modes.mjs --base http://127.0.0.1:4471 --out DIR
//     [--os win31,winxp,win2k,tiny10] [--engine rust,ts] [--force-rust] [--cdp-port 9718]
//
// --force-rust sets localStorage vibebox.rustEngine.force = 1, so presets on the Rust fallback list
// run on vibe-dev anyway. Run under /home/dev/.cache/vibeos-coord/slot browser.
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : fallback;
};
const base = option('--base', 'http://127.0.0.1:4471');
const out = option('--out', '/tmp/vibebox-modes');
const oses = option('--os', 'win31,winxp,win2k,tiny10').split(',').filter(Boolean);
const engines = option('--engine', 'rust,ts').split(',').filter(Boolean);
const forceRust = args.includes('--force-rust');
const cdpPort = Number(option('--cdp-port', '9718'));
fs.mkdirSync(out, { recursive: true });

const noHmr = `(()=>{const W=window.WebSocket;window.WebSocket=function(u,p){const l=[].concat(p||[]);if(l.includes('vite-hmr')||l.includes('vite-ping'))return Object.assign(new EventTarget(),{readyState:0,send(){},close(){}});return new W(u,p);};window.WebSocket.prototype=W.prototype;Object.assign(window.WebSocket,{CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3});})()`;

const prefs = (force) => `(()=>{
	localStorage.setItem('vibebox.suppressedWarnings', JSON.stringify({confirmScaledMode:true,confirmFullscreenMode:true}));
	localStorage.setItem('vibebox.seamless.skipConfirm','1');
	${force ? "localStorage.setItem('vibebox.rustEngine.force','1');" : "localStorage.removeItem('vibebox.rustEngine.force');"}
})()`;

// the display state of the running session, read from the page
const stateScript = (id) => `(()=>{
	const win=[...document.querySelectorAll('.vo-window')].find(w=>w.querySelector('.vibebox-runtime'));
	const screen=win?win.querySelector('.vibebox-screen'):null;
	const canvas=screen?screen.querySelector('canvas.vibebox-canvas'):null;
	const seam=screen?screen.querySelector('canvas.vibebox-seamless-canvas'):null;
	const iframe=screen?screen.querySelector('iframe'):null;
	const r=(e)=>{if(!e)return null;const b=e.getBoundingClientRect();return [Math.round(b.left),Math.round(b.top),Math.round(b.width),Math.round(b.height)];};
	return {
		window:r(win),screen:r(screen),
		canvas:canvas?{rect:r(canvas),w:canvas.width,h:canvas.height,opacity:canvas.style.opacity,cursor:canvas.style.cursor.slice(0,40)}:null,
		seamless:seam?{hidden:seam.hidden,w:seam.width,h:seam.height}:null,
		iframe:iframe?{rect:r(iframe),opacity:iframe.style.opacity}:null,
		guestWindows:screen?screen.querySelectorAll('canvas.vibebox-guest-window').length:0,
		fullscreen:!!document.fullscreenElement,
	};
})()`;

const hostCombo = async (page, key) => {
	const code = `Key${key.toUpperCase()}`;
	await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code: 'ControlRight', key: 'Control', windowsVirtualKeyCode: 17, location: 2 });
	await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'ControlRight', key: 'Control', windowsVirtualKeyCode: 17, location: 2 });
};

const litShare = (png) => {
	const img = decodePng(png);
	let lit = 0;
	for (let i = 0; i < img.width * img.height; i++) if (img.data[i * 4] + img.data[i * 4 + 1] + img.data[i * 4 + 2] > 24) lit++;
	return +(lit / (img.width * img.height)).toFixed(3);
};

const browser = await launchBrowser(cdpPort, 'vibebox-modes');
const results = [];
try {
	for (const os of oses) {
		for (const engine of engines) {
			const id = os.startsWith('vibedos-') ? os : `vibedos-${os}`;
			const res = { os: id, engine, modes: {} };
			const page = await openPage(browser.endpoint, { width: 1280, height: 800 });
			try {
				await page.send('Page.addScriptToEvaluateOnNewDocument', { source: noHmr });
				await page.goto(`${base}/`);
				await page.waitFor('document.readyState', 'load', 60000, (v) => v === 'complete');
				await page.waitFor('typeof window.vibeosApps', 'desktop', 60000, (v) => v === 'object');
				await page.eval(prefs(forceRust && engine === 'rust'));
				await page.eval(`(async()=>{const {vibeBoxStore}=await import('/src/dom/vibebox/model.ts');const vm=vibeBoxStore.getVm(${JSON.stringify(id)});if(!vm)return 'none';const copy={...vm};if(${JSON.stringify(engine)}==='ts')copy.vibeDosEngine='ts';else delete copy.vibeDosEngine;vibeBoxStore.upsertVm(copy);return 'ok';})()`);
				await page.eval(`vibeosApps.open('emulator')`);
				await page.waitFor(`!!document.querySelector('.vibebox-vm-row[data-vm-id="${id}"]')`, 'manager row', 30000);
				await page.eval(`document.querySelector('.vibebox-vm-row[data-vm-id="${id}"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
				await page.waitFor(`!!document.querySelector('.vibebox-runtime')`, 'runtime window', 60000);
				await pause(20000);
				res.engineUsed = await page.eval(`(()=>{const m=window.__vibeboxRustStats;return m&&m[${JSON.stringify(id)}]?'rust':'ts'})()`);
				const shot = async (mode) => {
					const s = await page.send('Page.captureScreenshot', { format: 'png' });
					const png = Buffer.from(s.data, 'base64');
					fs.writeFileSync(path.join(out, `${os}-${engine}-${mode}.png`), png);
					res.modes[mode] = { lit: litShare(png), state: await page.eval(stateScript(id)) };
				};
				await shot('windowed');
				await hostCombo(page, 'c');
				await pause(2500);
				await shot('scaled');
				await hostCombo(page, 'c');
				await pause(1500);
				await hostCombo(page, 'f');
				await pause(3000);
				await shot('fullscreen');
				await hostCombo(page, 'f');
				await pause(2000);
				await hostCombo(page, 'l');
				await pause(6000);
				await shot('seamless');
				await hostCombo(page, 'l');
				await pause(2000);
				await shot('back');
				res.console = page.console.filter((l) => /vibeDOS|rror/.test(l)).slice(-5);
			} catch (err) {
				res.error = String(err);
			}
			await page.send('Page.close').catch(() => {});
			results.push(res);
			console.log(JSON.stringify(res));
		}
	}
} finally {
	await browser.close();
}
fs.writeFileSync(path.join(out, 'modes.json'), JSON.stringify(results, null, '\t'));
