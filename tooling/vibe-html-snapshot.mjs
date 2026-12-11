#!/usr/bin/env node
// Captures static HTML/CSS snapshots of the running vibeOS desktop for the vibe-html pixel
// diff (tooling/vibe-html-diff.mjs). Each scene is the live DOM with scripts, iframes and
// canvases removed, form state written back into attributes, every stylesheet's rules in one
// style.css, and every url() and <img> source downloaded into assets/ so the page renders
// from disk with no network.
//
// Scenes: desktop (first load: panel, dock, welcome window), appmenu (the Applications menu
// open), ristretto (the Image Viewer window with its File menu open), disks (the Disks
// window). Apps that need the native session (Mousepad, Thunar) draw into canvases, which
// a snapshot cannot carry, so the window scenes use DOM apps.
//
// Usage (needs a served build, for example `python3 -m http.server 4461` in dist/, and a
// browser slot):
//   /home/dev/.cache/vibeos-coord/slot browser node tooling/vibe-html-snapshot.mjs
//     [--url=http://127.0.0.1:4461/] [--out=~/.cache/vibenative-build/html/pages]
//     [--scenes=desktop,appmenu,ristretto,disks] [--port=9471]

import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const url = arg('url', 'http://127.0.0.1:4461/');
const outRoot = resolve(arg('out', '~/.cache/vibenative-build/html/pages').replace(/^~/, homedir()));
const scenes = arg('scenes', 'desktop,appmenu,ristretto,disks').split(',');
const port = Number(arg('port', '9471'));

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
	clone.querySelectorAll('script, noscript, style, link, base, iframe, object, embed, video, audio').forEach((e) => e.remove());
	const live = [...document.querySelectorAll('canvas')];
	[...clone.querySelectorAll('canvas')].forEach((c, i) => {
		const d = document.createElement('div');
		for (const a of c.attributes) d.setAttribute(a.name, a.value);
		const r = live[i] ? live[i].getBoundingClientRect() : { width: c.width, height: c.height };
		d.style.width = r.width + 'px';
		d.style.height = r.height + 'px';
		d.setAttribute('data-vh-canvas', '1');
		c.replaceWith(d);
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
	return { html, css: text, blobs };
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

const setups = {
	desktop: async () => {},
	appmenu: async (page) => {
		await closeWelcome(page);
		await pause(500);
		await click(page, 45, 13);
		await pause(1200);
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
		const page = await openPage(browser.endpoint, { width: 1280, height: 800 });
		await page.send('Page.addScriptToEvaluateOnNewDocument', { source: noHmr });
		await page.goto(url);
		await page.waitFor(`!!document.querySelector('.vo-window')`, 'desktop window', 60000);
		await pause(4000);
		await setups[scene](page);
		const snap = await page.eval(capture);
		const dir = join(outRoot, scene);
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(join(dir, 'res'), { recursive: true });
		const cache = new Map();
		for (const [u, b64] of Object.entries(snap.blobs ?? {})) {
			const name = createHash('sha256').update(u).digest('hex').slice(0, 16) + '.bin';
			writeFileSync(join(dir, 'res', name), Buffer.from(b64, 'base64'));
			cache.set(u, 'res/' + name);
		}
		const css = await localize(snap.css, dir, cache);
		const html = await localize(snap.html, dir, cache);
		writeFileSync(join(dir, 'style.css'), css);
		writeFileSync(join(dir, 'index.html'), html);
		await page.screenshot(join(dir, 'live.png'));
		const assets = [...cache.values()].filter(Boolean).length;
		summary.push({ scene, htmlBytes: html.length, cssBytes: css.length, assets, errors: page.errors.length });
		console.log(`${scene}: ${(html.length / 1024).toFixed(0)} KiB html, ${(css.length / 1024).toFixed(0)} KiB css, ${assets} assets -> ${dir}`);
	}
} finally {
	await browser.close();
}
writeFileSync(join(outRoot, 'snapshots.json'), JSON.stringify({ at: new Date().toISOString(), url, summary }, null, '\t'));
