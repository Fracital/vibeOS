#!/usr/bin/env node
// Captures static HTML/CSS snapshots of the running vibeOS desktop for the vibe-html pixel
// diff (tooling/vibe-html-diff.mjs). Each scene is the live DOM with scripts and iframes
// removed, form state written back into attributes, every stylesheet's rules in one
// style.css, and every url() and <img> source downloaded into res/ so the page renders
// from disk with no network. A <canvas> (the xfdesktop backdrop, panel separators, Win32
// GDI surfaces) becomes an <img data-vh-canvas> of its current bitmap: the app draws those
// pixels itself, so both renderers get the same bitmap and only the page around it differs.
//
// Scenes, all on the native session once it is up (data-native-shell="native"):
//   desktop    the bare desktop: panel, dock, desktop icons, no windows
//   appmenu    the Applications menu open
//   thunar     a Thunar window (thunar.desktop)
//   terminal   an xfce4-terminal window
//   vibebox    the vibeBox Manager
//   winxp      the Windows XP explorer.exe desktop session (winxp-hle-desktop)
//   ristretto, disks: DOM apps from the first round (Image Viewer with its File menu, Disks)
//
// Usage (needs a dev server, for example `npx astro dev --port 4483 --ignore-lock`, and a
// browser slot):
//   /home/dev/.cache/vibeos-coord/slot browser node tooling/vibe-html-snapshot.mjs
//     [--url=http://127.0.0.1:4483/] [--out=~/.cache/vibenative-build/html/pages]
//     [--scenes=desktop,appmenu,thunar,terminal,vibebox,winxp] [--port=9471] [--allow-legacy]

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const url = arg('url', 'http://127.0.0.1:4483/');
const outRoot = resolve(arg('out', '~/.cache/vibenative-build/html/pages').replace(/^~/, homedir()));
const scenes = arg('scenes', 'desktop,appmenu,thunar,terminal,vibebox,winxp').split(',');
const port = Number(arg('port', '9471'));
const allowLegacy = args.includes('--allow-legacy');

// vite's HMR socket would reload the page when another agent edits src/ mid-capture
const noHmr = `(()=>{const W=window.WebSocket;window.WebSocket=function(u,p){if(String(p).includes('vite-hmr')){return Object.assign(new EventTarget(),{readyState:0,send(){},close(){},url:String(u),protocol:'vite-hmr'});}return new W(u,p);};window.WebSocket.prototype=W.prototype;Object.assign(window.WebSocket,{CONNECTING:0,OPEN:1,CLOSING:2,CLOSED:3});})()`;

// runs in the page: the serialized document, its CSS and every absolute asset URL
const capture = `(async () => {
	const abs = (u, base) => { try { return new URL(u, base).href; } catch { return u; } };
	const fixUrls = (text, base) => text.replace(/url\\(\\s*(?:"([^"]*)"|'([^']*)'|([^'")\\s]*))\\s*\\)/g, (m, a, b, c) => {
		const u = a ?? b ?? c ?? '';
		return u.startsWith('data:') ? m : 'url("' + abs(u, base).replace(/"/g, '%22') + '")';
	});
	const css = [];
	const sheetText = (s) => {
		let rules;
		try { rules = s.cssRules; } catch { return; }
		const base = s.href || document.baseURI;
		css.push(fixUrls([...rules].map((r) => r.cssText).join('\\n'), base));
	};
	for (const s of document.styleSheets) sheetText(s);
	for (const s of document.adoptedStyleSheets || []) sheetText(s);
	// form state lives in properties; the snapshot needs it in attributes
	for (const el of document.querySelectorAll('input, textarea, select')) {
		if (el.type === 'checkbox' || el.type === 'radio') el.toggleAttribute('checked', el.checked);
		else if (el.tagName === 'TEXTAREA') el.textContent = el.value;
		else if (el.tagName === 'SELECT') [...el.options].forEach((o) => o.toggleAttribute('selected', o.selected));
		else el.setAttribute('value', el.value);
	}
	const clone = document.documentElement.cloneNode(true);
	const clips = {};
	// an iframe's document (the spotlight video, web apps) is out of reach: it becomes an
	// <img> of its on-screen pixels, taken by the caller from a clipped screenshot
	const liveFrames = [...document.querySelectorAll('iframe')];
	[...clone.querySelectorAll('iframe')].forEach((f, i) => {
		const r = liveFrames[i] ? liveFrames[i].getBoundingClientRect() : null;
		if (!r || r.width <= 0 || r.height <= 0) return f.remove();
		const img = document.createElement('img');
		for (const a of f.attributes) if (a.name !== 'src' && a.name !== 'srcdoc') img.setAttribute(a.name, a.value);
		const key = 'vh-iframe:' + i + ':png';
		clips[key] = { x: r.x, y: r.y, width: r.width, height: r.height };
		img.setAttribute('src', key);
		img.setAttribute('data-vh-iframe', '1');
		img.setAttribute('width', String(Math.round(r.width)));
		img.setAttribute('height', String(Math.round(r.height)));
		f.replaceWith(img);
	});
	clone.querySelectorAll('script, noscript, style, link, base, object, embed, video, audio').forEach((e) => e.remove());
	const live = [...document.querySelectorAll('canvas')];
	const canvases = {};
	[...clone.querySelectorAll('canvas')].forEach((c, i) => {
		const src = live[i];
		const img = document.createElement('img');
		for (const a of c.attributes) img.setAttribute(a.name, a.value);
		img.setAttribute('data-vh-canvas', '1');
		// a canvas's intrinsic size is its bitmap size, which width/height give an <img> too
		img.setAttribute('width', String(src ? src.width : c.width));
		img.setAttribute('height', String(src ? src.height : c.height));
		let data = '';
		try {
			if (src && src.width > 0 && src.height > 0) data = src.toDataURL('image/png');
		} catch {}
		const key = 'vh-canvas:' + i + ':png';
		const r = src ? src.getBoundingClientRect() : null;
		if (data.startsWith('data:image/png;base64,')) {
			canvases[key] = data.slice(22);
			img.setAttribute('src', key);
		} else if (r && r.width > 0 && r.height > 0) {
			// a canvas handed to an OffscreenCanvas (the Win32 GDI surfaces) has no readable
			// bitmap here: the caller takes its on-screen pixels from a clipped screenshot
			clips[key] = { x: r.x, y: r.y, width: r.width, height: r.height };
			img.setAttribute('src', key);
			img.setAttribute('width', String(Math.round(r.width)));
			img.setAttribute('height', String(Math.round(r.height)));
		}
		c.replaceWith(img);
	});
	for (const el of clone.querySelectorAll('[style]')) el.setAttribute('style', fixUrls(el.getAttribute('style'), document.baseURI));
	for (const el of clone.querySelectorAll('img[src]')) el.setAttribute('src', abs(el.getAttribute('src'), document.baseURI));
	for (const el of clone.querySelectorAll('img[srcset]')) el.removeAttribute('srcset');
	const head = clone.querySelector('head') || clone.insertBefore(document.createElement('head'), clone.firstChild);
	const meta = document.createElement('meta');
	meta.setAttribute('charset', 'utf-8');
	head.prepend(meta);
	const link = document.createElement('link');
	link.setAttribute('rel', 'stylesheet');
	link.setAttribute('href', 'style.css');
	head.append(link);
	const html = '<!doctype html>\\n' + clone.outerHTML, text = css.join('\\n');
	// blob: URLs (the prefetched wallpaper) only exist in this page: hand their bytes over
	const blobs = {};
	for (const m of (html + text).matchAll(/blob:[^"')&\\s]+/g)) {
		if (blobs[m[0]]) continue;
		try {
			const buf = new Uint8Array(await (await fetch(m[0])).arrayBuffer());
			let bin = '';
			for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
			blobs[m[0]] = btoa(bin);
		} catch {}
	}
	return { html, css: text, blobs, canvases, clips };
})()`;

const assetName = (u) => {
	const h = createHash('sha256').update(u).digest('hex').slice(0, 16);
	let ext = extname(new URL(u).pathname).toLowerCase();
	if (!/^\.[a-z0-9]{1,5}$/.test(ext)) ext = '';
	return h + ext;
};

// downloads every absolute http(s) URL in text into dir/assets and points the text at it
const localize = async (text, dir, cache) => {
	const urls = new Set();
	for (const m of text.matchAll(/url\("(https?:[^"]+)"\)/g)) urls.add(m[1]);
	for (const m of text.matchAll(/url\(&quot;(https?:.+?)&quot;\)/g)) urls.add(m[1]);
	for (const m of text.matchAll(/<img[^>]*\ssrc="(https?:[^"]+)"/g)) urls.add(m[1].replace(/&amp;/g, '&'));
	for (const u of urls) {
		if (cache.has(u)) continue;
		cache.set(u, null);
		try {
			const res = await fetch(u);
			if (!res.ok) continue;
			const name = assetName(u);
			writeFileSync(join(dir, 'res', name), Buffer.from(await res.arrayBuffer()));
			cache.set(u, 'res/' + name);
		} catch {
			// unreachable asset: leave the absolute URL, both renderers then miss it alike
		}
	}
	let out = text;
	for (const [u, local] of cache) {
		if (!local) continue;
		out = out.split(u).join(local);
		const amp = u.replace(/&/g, '&amp;');
		if (amp !== u) out = out.split(amp).join(local);
	}
	return out;
};

const click = async (page, x, y) => {
	for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
		await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
};

const closeWelcome = (page) =>
	page.eval(`(() => { const w = [...document.querySelectorAll('.vo-window')].find((e) => e.querySelector('.vo-welcome-window'));
		const c = w && w.querySelector('.vo-window-close'); if (c) c.click(); return !!c; })()`);

// launches an app and waits for its window: a new .vo-window, then time to paint
const openWindow = async (page, launch, settleMs = 3000) => {
	const before = await page.eval(`document.querySelectorAll('.vo-window, .vo-gtk-holder').length`);
	await page.eval(launch);
	await page.waitFor(`document.querySelectorAll('.vo-window, .vo-gtk-holder').length > ${before}`, launch, 60000);
	await pause(settleMs);
};

const setups = {
	desktop: async (page) => {
		await closeWelcome(page);
		await pause(1500);
	},
	appmenu: async (page) => {
		await closeWelcome(page);
		await pause(500);
		await click(page, 45, 13);
		await pause(1200);
	},
	thunar: async (page) => {
		await closeWelcome(page);
		await openWindow(page, `vibeosApps.launch('thunar.desktop')`, 5000);
	},
	terminal: async (page) => {
		await closeWelcome(page);
		await openWindow(page, `vibeosApps.launch('xfce4-terminal.desktop')`, 5000);
	},
	vibebox: async (page) => {
		await closeWelcome(page);
		await openWindow(page, `vibeosApps.open('vibebox')`);
	},
	winxp: async (page) => {
		await closeWelcome(page);
		await openWindow(page, `vibeosApps.open('winxp-hle-desktop')`, 1000);
		// explorer.exe boots in the Win32 HLE: wait for the taskbar's GDI surface, then idle
		await page.waitFor(`[...document.querySelectorAll('canvas.w32-gdi-canvas')].some((c) => c.getBoundingClientRect().width > 0)`, 'explorer taskbar', 150000);
		await pause(6000);
	},
	ristretto: async (page) => {
		await closeWelcome(page);
		await page.eval(`vibeosApps.launch('vibeos-ristretto.desktop')`);
		await pause(2500);
		const at = await page.eval(`(() => { const w = [...document.querySelectorAll('.vo-window')].pop();
			const bar = w && w.querySelector('[class*=menubar],[role=menubar]');
			const item = bar && (bar.querySelector('[role=menuitem], button, li, span') || bar.firstElementChild);
			if (!item) return null; const r = item.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
		if (at) await click(page, at[0], at[1]);
		await pause(1000);
	},
	disks: async (page) => {
		await closeWelcome(page);
		await page.eval(`vibeosApps.launch('vibeos-gnome-disks.desktop')`);
		await pause(2500);
	},
};

const browser = await launchBrowser(port, 'vh-snapshot');
const summary = [];
try {
	for (const scene of scenes) {
		if (!setups[scene]) throw Error(`unknown scene ${scene}`);
		// the native session sometimes falls back to the HTML shell, and explorer.exe sometimes
		// does not come up: each scene gets three tries on a fresh page, so every scene shows
		// the same (native) desktop
		let page = null, shell = '', snap = null;
		for (let attempt = 1; attempt <= 3 && !snap; attempt++) {
			page = await openPage(browser.endpoint, { width: 1280, height: 800 });
			try {
				await page.send('Page.addScriptToEvaluateOnNewDocument', { source: noHmr });
				await page.goto(url);
				await page.waitFor(`!!document.querySelector('.vo-window')`, 'desktop window', 120000);
				await page.waitFor(`['native', 'legacy'].includes(document.getElementById('vibeos-root')?.dataset.nativeShell ?? 'legacy')`, 'native session', 120000);
				shell = await page.eval(`document.getElementById('vibeos-root')?.dataset.nativeShell ?? ''`);
				if (shell !== 'native' && !allowLegacy) throw Error(`shell is ${shell}`);
				await pause(4000);
				await setups[scene](page);
				await page.screenshot(join(outRoot, `.${scene}-live.png`));
				snap = await page.eval(capture);
			} catch (err) {
				console.log(`${scene}: try ${attempt} failed: ${err.message}`);
				await page.close().catch(() => {});
				page = null;
			}
		}
		if (!snap) {
			console.log(`${scene}: skipped`);
			continue;
		}
		const dir = join(outRoot, scene);
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(join(dir, 'res'), { recursive: true });
		const cache = new Map();
		for (const [u, b64] of Object.entries(snap.blobs ?? {})) {
			const name = createHash('sha256').update(u).digest('hex').slice(0, 16) + '.bin';
			writeFileSync(join(dir, 'res', name), Buffer.from(b64, 'base64'));
			cache.set(u, 'res/' + name);
		}
		for (const [key, b64] of Object.entries(snap.canvases ?? {})) {
			const name = 'canvas-' + key.split(':')[1] + '.png';
			writeFileSync(join(dir, 'res', name), Buffer.from(b64, 'base64'));
			cache.set(key, 'res/' + name);
		}
		for (const [key, clip] of Object.entries(snap.clips ?? {})) {
			const name = key.split(':')[0].slice(3) + '-' + key.split(':')[1] + '.png';
			const shot = await page.send('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } });
			writeFileSync(join(dir, 'res', name), Buffer.from(shot.data, 'base64'));
			cache.set(key, 'res/' + name);
		}
		const css = await localize(snap.css, dir, cache);
		const html = await localize(snap.html, dir, cache);
		writeFileSync(join(dir, 'style.css'), css);
		writeFileSync(join(dir, 'index.html'), html);
		renameSync(join(outRoot, `.${scene}-live.png`), join(dir, 'live.png'));
		const assets = [...cache.values()].filter(Boolean).length;
		summary.push({ scene, shell, canvases: Object.keys(snap.canvases ?? {}).length, clips: Object.keys(snap.clips ?? {}).length, htmlBytes: html.length, cssBytes: css.length, assets, errors: page.errors.length });
		await page.close().catch(() => {});
		console.log(`${scene}: ${(html.length / 1024).toFixed(0)} KiB html, ${(css.length / 1024).toFixed(0)} KiB css, ${assets} assets -> ${dir}`);
	}
} finally {
	await browser.close();
}
// a run of some scenes keeps the other scenes' rows
let previous = [];
try {
	previous = JSON.parse(readFileSync(join(outRoot, 'snapshots.json'), 'utf8')).summary ?? [];
} catch {}
const merged = [...previous.filter((row) => !summary.some((s) => s.scene === row.scene)), ...summary];
writeFileSync(join(outRoot, 'snapshots.json'), JSON.stringify({ at: new Date().toISOString(), url, summary: merged }, null, '\t'));
