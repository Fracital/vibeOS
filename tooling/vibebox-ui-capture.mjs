#!/usr/bin/env node
// Captures the browser vibeBox UI components as references for vibeBox Native's vibe-html UI
// (rust/crates/vibe-box/src/ui): for each scene, a Chromium screenshot of the component's window
// (<scene>.png), its markup (<scene>.html) and the VM store data the manager lists (vms.json),
// plus one style.css with every stylesheet rule of the page and its url() assets in res/, so
// vibe-html renders the same CSS from disk. `vibebox ui <scene> --diff` compares against these.
//
// Scenes: manager (vibeBox Manager), about (Help > About vibeBox), settings (Windows XP >
// Settings > System), runtime (a running MS-DOS 4.01 window with its menus and status bar),
// splash (the Windows XP boot screen canvas of osBootSplash.ts, 2.6 s after show()).
//
// Usage (needs a dev server, for example `npx astro dev --port 4497 --ignore-lock`, and a
// browser slot):
//   /home/dev/.cache/vibeos-coord/slot browser node tooling/vibebox-ui-capture.mjs
//     [--url=http://127.0.0.1:4497/] [--out=~/.cache/vibebox/ui-ref] [--scenes=manager,about,settings,runtime]

import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const url = arg('url', 'http://127.0.0.1:4497/');
const out = resolve(arg('out', '~/.cache/vibebox/ui-ref').replace(/^~/, homedir()));
const scenes = arg('scenes', 'manager,about,settings,runtime,splash').split(',');
mkdirSync(join(out, 'res'), { recursive: true });

// vite's HMR socket would reload the page when another agent edits src/ mid-capture
const noHmr = `(()=>{const W=window.WebSocket;window.WebSocket=function(u,p){if(String(p).includes('vite-hmr')){return Object.assign(new EventTarget(),{readyState:0,send(){},close(){},url:String(u),protocol:'vite-hmr'});}return new W(u,p);};window.WebSocket.prototype=W.prototype;Object.assign(window.WebSocket,{CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3});})()`;

// in the page: the window element whose content matches `sel`, as markup plus its rect
const grab = (sel) => `(() => {
	const w = [...document.querySelectorAll('.vo-window')].reverse().find((e) => e.querySelector(${JSON.stringify(sel)}));
	if (!w) return null;
	for (const el of w.querySelectorAll('input, textarea, select')) {
		if (el.type === 'checkbox' || el.type === 'radio') el.toggleAttribute('checked', el.checked);
		else if (el.tagName === 'SELECT') [...el.options].forEach((o) => o.toggleAttribute('selected', o.selected));
		else el.setAttribute('value', el.value);
	}
	const r = w.getBoundingClientRect();
	const abs = (u) => { try { return new URL(u, document.baseURI).href; } catch { return u; } };
	const clone = w.cloneNode(true);
	for (const img of clone.querySelectorAll('img[src]')) img.setAttribute('src', abs(img.getAttribute('src')));
	for (const c of w.querySelectorAll('canvas')) c.setAttribute('data-vh-size', c.width + 'x' + c.height);
	// the window's ancestors up to <body> (#vibeos-root carries the xfwm theme attributes and
	// variables every frame rule is scoped under)
	const ancestors = [];
	for (let p = w.parentElement; p && p !== document.body; p = p.parentElement) {
		ancestors.unshift({ tag: p.tagName.toLowerCase(), attrs: Object.fromEntries([...p.attributes].map((a) => [a.name, a.value])) });
	}
	return { x: r.x, y: r.y, width: r.width, height: r.height, html: clone.outerHTML, ancestors };
})()`;

const capturePageCss = `(async () => {
	const abs = (u, base) => { try { return new URL(u, base).href; } catch { return u; } };
	const fix = (text, base) => text.replace(/url\\(\\s*(?:"([^"]*)"|'([^']*)'|([^'")\\s]*))\\s*\\)/g, (m, a, b, c) => {
		const u = a ?? b ?? c ?? '';
		return u.startsWith('data:') ? m : 'url("' + abs(u, base).replace(/"/g, '%22') + '")';
	});
	const css = [];
	const add = (s) => { let rules; try { rules = s.cssRules; } catch { return; } css.push(fix([...rules].map((r) => r.cssText).join('\\n'), s.href || document.baseURI)); };
	for (const s of document.styleSheets) add(s);
	for (const s of document.adoptedStyleSheets || []) add(s);
	const attrs = (el) => Object.fromEntries([...el.attributes].map((a) => [a.name, a.value]));
	// the desktop's DejaVu faces load from blob: URLs, which die with the page: carry their bytes
	const blobs = {};
	for (const m of css.join('\\n').matchAll(/url\\("(blob:[^"]+)"\\)/g)) {
		if (blobs[m[1]]) continue;
		try {
			const b = new Uint8Array(await (await fetch(m[1])).arrayBuffer());
			let bin = '';
			for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
			blobs[m[1]] = btoa(bin);
		} catch {}
	}
	return { css: css.join('\\n'), html: attrs(document.documentElement), body: attrs(document.body), blobs };
})()`;

const clickAt = async (page, x, y, count = 1) => {
	for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
		await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: count });
	}
};

// clicks the visible element matching `sel` whose text contains `text`
const clickText = async (page, sel, text, count = 1) => {
	const r = await page.eval(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].reverse()
		.find((x) => x.offsetParent !== null && x.textContent.replace(/_/g, '').includes(${JSON.stringify(text)}));
		if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
	if (!r) throw Error(`no ${sel} with text ${text}`);
	await clickAt(page, r[0], r[1], count);
	await pause(600);
};

const openManager = async (page) => {
	// 'emulator' is the vibeBox app id (the one manager for both engines)
	await page.eval(`vibeosApps.open('emulator')`);
	await page.waitFor(`!!document.querySelector('.vibebox-manager')`, 'vibeBox Manager', 30000);
	await pause(1500);
};

const setups = {
	manager: { sel: '.vibebox-manager', run: async () => {} },
	about: {
		sel: '.vibebox-about-window',
		run: async (page) => {
			await clickText(page, '.vibebox-manager [class*=menubar] *', 'Help');
			await clickText(page, '[class*=menu] *', 'About vibeBox');
			await pause(800);
		},
		after: async (page) => {
			await clickText(page, '.vibebox-about-window button', 'Close');
		},
	},
	settings: {
		sel: '.vibebox-settings-page-wrap',
		run: async (page) => {
			await clickText(page, '.vibebox-vm-row', 'Windows XP');
			await clickText(page, '.vibebox-manager [class*=toolbar] *', 'Settings');
			await page.waitFor(`!!document.querySelector('.vibebox-settings-page-wrap')`, 'settings', 15000);
			await clickText(page, '.vibebox-settings-cat', 'System');
			await pause(800);
		},
		after: async (page) => {
			await clickText(page, '.vo-window:has(.vibebox-settings-page-wrap) button', 'Cancel');
		},
	},
	runtime: {
		sel: '.vibebox-runtime',
		run: async (page) => {
			await clickText(page, '.vibebox-vm-row', 'MS-DOS 4.01');
			await page.eval(`document.querySelector('.vibebox-vm-row[data-vm-id="vibedos-msdos"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
			await page.waitFor(`!!document.querySelector('.vibebox-runtime')`, 'runtime window', 60000);
			await pause(6000);
		},
	},
};

const browser = await launchBrowser(Number(arg('port', '9484')), 'vbui');
const assets = new Map();
const localize = async (text) => {
	const urls = new Set([...text.matchAll(/https?:\/\/127\.0\.0\.1:\d+\/[^"')\s]+/g)].map((m) => m[0]));
	for (const u of urls) {
		if (!assets.has(u)) {
			// keep the site path (res/vibebox-icons/new_32px.png), so the native UI names its
			// assets the way the browser build does
			const rel = decodeURIComponent(new URL(u).pathname).replace(/^\/+/, '').replace(/\.\.+/g, '.');
			const file = join(out, 'res', rel);
			try {
				const res = await fetch(u);
				if (res.ok) {
					mkdirSync(dirname(file), { recursive: true });
					writeFileSync(file, Buffer.from(await res.arrayBuffer()));
				}
			} catch {
				// a missing asset renders as nothing in both engines
			}
			assets.set(u, 'res/' + rel);
		}
		text = text.split(u).join(assets.get(u));
	}
	return text;
};

try {
	const report = [];
	const page = await openPage(browser.endpoint, { width: 1280, height: 800 });
	await page.send('Page.addScriptToEvaluateOnNewDocument', { source: noHmr });
	await page.goto(url);
	await page.waitFor(`typeof window.vibeosApps === 'object'`, 'desktop', 90000);
	await pause(4000);
	await page.eval(`(() => { const w = [...document.querySelectorAll('.vo-window')].find((e) => e.querySelector('.vo-welcome-window'));
		const c = w && w.querySelector('.vo-window-close'); if (c) c.click(); })()`);
	await openManager(page);
	const vms = await page.eval(`(async () => { const m = await import('/src/dom/vibebox/model.ts'); const s = m.vibeBoxStore;
		const icon = (id, sel) => document.querySelector('.vibebox-vm-row[data-vm-id="' + id + '"] ' + sel)?.getAttribute('src') ?? null;
		return s.getVms().map((v) => ({ id: v.id, name: v.name, group: v.group ?? null, osType: v.osType ?? null, state: s.getState(v.id), memoryMb: v.memoryMb, cpuCount: v.cpuCount,
			icon: icon(v.id, '.vibebox-vm-icon img'), stateIcon: icon(v.id, '.vibebox-vm-state img'), stateLabel: document.querySelector('.vibebox-vm-row[data-vm-id="' + v.id + '"] .vibebox-vm-state span')?.textContent ?? null,
			badge: (() => { const b = document.querySelector('.vibebox-vm-row[data-vm-id="' + v.id + '"] .vibebox-engine-badge'); return b ? { cls: b.className, text: b.textContent, title: b.title } : null; })() })); })()`).catch((e) => String(e));
	writeFileSync(join(out, 'vms.json'), JSON.stringify(vms, null, '\t'));
	// the stylesheets first: a scene that fails later still leaves a usable reference set
	const pageCss = await page.eval(capturePageCss);
	let cssText = pageCss.css;
	Object.entries(pageCss.blobs ?? {}).forEach(([u, b64], i) => {
		const name = `fonts/blob-${i}.ttf`;
		mkdirSync(join(out, 'res', 'fonts'), { recursive: true });
		writeFileSync(join(out, 'res', name), Buffer.from(b64, 'base64'));
		cssText = cssText.split(u).join('res/' + name);
	});
	writeFileSync(join(out, 'style.css'), await localize(cssText));
	writeFileSync(join(out, 'root.json'), JSON.stringify({ html: pageCss.html, body: pageCss.body }, null, '\t'));
	for (const scene of scenes) {
		if (scene === 'splash') {
			// the Windows XP boot screen canvas (osBootSplash.ts) after its palette fade, with the
			// progress cells running: raw canvas pixels at 640x480 and the time since show()
			const shot = await page.eval(`(async () => { const m = await import('/src/dom/vibebox/osBootSplash.ts');
				const c = m.createWindowsBootSplash('winxp'); c.element.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:480px;z-index:99999';
				document.body.append(c.element); const t0 = performance.now(); c.show();
				await new Promise((r) => setTimeout(r, 2600));
				const cv = c.element.querySelector('canvas'); const url = cv.toDataURL('image/png'); const ms = performance.now() - t0; c.dispose();
				return { url, ms }; })()`);
			writeFileSync(join(out, 'splash.png'), Buffer.from(shot.url.split(',')[1], 'base64'));
			writeFileSync(join(out, 'splash.json'), JSON.stringify({ width: 640, height: 480, elapsedMs: shot.ms }));
			report.push({ scene, width: 640, height: 480, elapsedMs: Math.round(shot.ms) });
			continue;
		}
		const s = setups[scene];
		if (!s) throw Error(`unknown scene ${scene}`);
		await s.run(page);
		const g = await page.eval(grab(s.sel));
		if (!g) throw Error(`${scene}: window not found`);
		const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: g.x, y: g.y, width: g.width, height: g.height, scale: 1 } });
		writeFileSync(join(out, `${scene}.png`), Buffer.from(shot.data, 'base64'));
		writeFileSync(join(out, `${scene}.html`), await localize(g.html));
		writeFileSync(join(out, `${scene}.json`), JSON.stringify({ x: g.x, y: g.y, width: g.width, height: g.height, ancestors: g.ancestors }, null, '\t'));
		report.push({ scene, width: g.width, height: g.height, htmlBytes: g.html.length });
		if (s.after) await s.after(page);
	}
	writeFileSync(join(out, 'report.json'), JSON.stringify({ at: new Date().toISOString(), url, chrome: browser.version, scenes: report, assets: assets.size, errors: page.errors.slice(0, 10) }, null, '\t'));
	console.log(JSON.stringify(report));
	if (page.errors.length) console.log('page errors:', page.errors.slice(0, 5));
} finally {
	await browser.close();
}
