#!/usr/bin/env node
// Pixel diff of vibe-html (native/vibe-html, the software rasterizer) against headless
// Chromium on the static desktop snapshots tooling/vibe-html-snapshot.mjs writes. Both
// renderers load the same index.html + style.css + res/ from disk at the same viewport with
// scrollbars hidden, so every difference is the engine's.
//
// Per page it writes chrome.png, vibe.png and diff.png (Chromium's render dimmed to gray,
// pixels over the threshold in red) and prints: pixels differing at all, pixels whose max
// channel difference is over 8 and over the threshold, the same over-threshold share
// against live.png (the running desktop the snapshot came from, diff-live.png), mean
// absolute error per channel, and vibe-html's load and frame times.
//
// Usage (browser slot):
//   /home/dev/.cache/vibeos-coord/slot browser node tooling/vibe-html-diff.mjs
//     [--pages=~/.cache/vibenative-build/html/pages] [--out=~/.cache/vibenative-build/html/diff]
//     [--bin=~/.cache/vibenative-build/html/build/vibe-html-render] [--threshold=32]
//     [--size=1280x800] [--port=9472] [--only=desktop,appmenu]

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { decodePng, launchBrowser, openPage, pause } from './cdp-browser.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const home = (p) => resolve(p.replace(/^~/, homedir()));
const pagesDir = home(arg('pages', '~/.cache/vibenative-build/html/pages'));
const outDir = home(arg('out', '~/.cache/vibenative-build/html/diff'));
const bin = home(arg('bin', '~/.cache/vibenative-build/html/build/vibe-html-render'));
const threshold = Number(arg('threshold', '32'));
const [width, height] = arg('size', '1280x800').split('x').map(Number);
const port = Number(arg('port', '9472'));
const only = arg('only', '') ? new Set(arg('only', '').split(',')) : null;

const crcTable = new Uint32Array(256).map((_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
const crc32 = (buf) => {
	let c = 0xffffffff;
	for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type, data) => {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, 'ascii');
	data.copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
};
// rgba: w * h * 4 bytes
const encodePng = (rgba, w, h) => {
	const raw = Buffer.alloc((w * 4 + 1) * h);
	for (let y = 0; y < h; y++) {
		raw[y * (w * 4 + 1)] = 0;
		Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0);
	ihdr.writeUInt32BE(h, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', deflateSync(raw, { level: 6 })),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
};
// decodePng (cdp-browser.mjs) always returns RGBA bytes in .data
const toRgba = (img) => img.data;

const compare = (a, b, w, h) => {
	let differ = 0, over8 = 0, over = 0, sum = 0;
	const diff = new Uint8Array(w * h * 4);
	for (let i = 0; i < w * h; i++) {
		const o = i * 4;
		let m = 0;
		for (let c = 0; c < 3; c++) {
			const d = Math.abs(a[o + c] - b[o + c]);
			sum += d;
			if (d > m) m = d;
		}
		if (m > 0) differ++;
		if (m > 8) over8++;
		const gray = Math.round((a[o] * 0.299 + a[o + 1] * 0.587 + a[o + 2] * 0.114) * 0.35 + 140);
		if (m > threshold) {
			over++;
			diff[o] = 255;
			diff[o + 1] = 0;
			diff[o + 2] = 0;
		} else {
			diff[o] = diff[o + 1] = diff[o + 2] = gray;
		}
		diff[o + 3] = 255;
	}
	const n = w * h;
	return { differPct: (100 * differ) / n, over8Pct: (100 * over8) / n, overPct: (100 * over) / n, meanAbs: sum / (n * 3), diff };
};

const scenes = readdirSync(pagesDir).filter((d) => existsSync(join(pagesDir, d, 'index.html')) && (!only || only.has(d)));
if (!scenes.length) throw Error(`no snapshots in ${pagesDir} (run tooling/vibe-html-snapshot.mjs)`);
mkdirSync(outDir, { recursive: true });
const browser = await launchBrowser(port, 'vh-diff');
const results = [];
try {
	for (const scene of scenes) {
		const dir = join(pagesDir, scene);
		const sceneOut = join(outDir, scene);
		mkdirSync(sceneOut, { recursive: true });

		const page = await openPage(browser.endpoint, { width, height });
		await page.send('Emulation.setScrollbarsHidden', { hidden: true });
		await page.goto('file://' + join(dir, 'index.html'));
		await page.waitFor(`document.readyState === 'complete'`, 'load', 30000);
		await page.eval(`document.fonts.ready.then(() => true)`);
		await pause(500);
		await page.screenshot(join(sceneOut, 'chrome.png'));
		await page.send('Page.close').catch(() => {});

		const t0 = performance.now();
		const log = execFileSync(bin, ['index.html', join(sceneOut, 'vibe.png'), '--size', `${width}x${height}`, '--hide-scrollbars', '--repeat', '5'], {
			cwd: dir,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const wallMs = performance.now() - t0;
		const timing = /load ([\d.]+) ms, first frame ([\d.]+) ms .*?(\d+) items\)(?:, median frame ([\d.]+) ms)?/.exec(log);

		const chrome = decodePng(readFileSync(join(sceneOut, 'chrome.png')));
		const vibe = decodePng(readFileSync(join(sceneOut, 'vibe.png')));
		if (chrome.width !== vibe.width || chrome.height !== vibe.height)
			throw Error(`${scene}: size ${chrome.width}x${chrome.height} vs ${vibe.width}x${vibe.height}`);
		const r = compare(toRgba(chrome), toRgba(vibe), chrome.width, chrome.height);
		writeFileSync(join(sceneOut, 'diff.png'), encodePng(r.diff, chrome.width, chrome.height));
		// the live desktop the snapshot came from: what is left over is the snapshot's loss
		// (canvases as images, state the static page cannot hold), plus the engine's own
		let live = null;
		if (existsSync(join(dir, 'live.png'))) {
			const shot = decodePng(readFileSync(join(dir, 'live.png')));
			if (shot.width === vibe.width && shot.height === vibe.height) {
				live = compare(toRgba(shot), toRgba(vibe), vibe.width, vibe.height);
				writeFileSync(join(sceneOut, 'diff-live.png'), encodePng(live.diff, vibe.width, vibe.height));
			}
		}
		const row = {
			scene,
			differPct: +r.differPct.toFixed(2),
			over8Pct: +r.over8Pct.toFixed(2),
			overThresholdPct: +r.overPct.toFixed(2),
			liveOverThresholdPct: live ? +live.overPct.toFixed(2) : null,
			meanAbs: +r.meanAbs.toFixed(2),
			loadMs: timing ? +timing[1] : null,
			firstFrameMs: timing ? +timing[2] : null,
			medianFrameMs: timing && timing[4] ? +timing[4] : null,
			items: timing ? +timing[3] : null,
			processMs: +wallMs.toFixed(0),
		};
		results.push(row);
		console.log(
			`${scene.padEnd(12)} differ ${row.differPct.toFixed(2).padStart(6)}%  over 8: ${row.over8Pct.toFixed(2).padStart(6)}%  over ${threshold}: ${row.overThresholdPct.toFixed(2).padStart(6)}%  vs live: ${String(row.liveOverThresholdPct).padStart(6)}%  ` +
				`mean abs ${row.meanAbs.toFixed(2).padStart(5)}  vibe-html load ${row.loadMs} ms, first frame ${row.firstFrameMs} ms, ` +
				`median ${row.medianFrameMs} ms, ${row.items} items`
		);
	}
} finally {
	await browser.close();
}
writeFileSync(join(outDir, 'report.json'), JSON.stringify({ at: new Date().toISOString(), threshold, width, height, chrome: browser.version, results }, null, '\t'));
console.log(`report: ${join(outDir, 'report.json')}`);
