#!/usr/bin/env node
/**
 * Generate 1:1 1024x768 HTML+CSS desktop documents for all 9 Windows editions,
 * render each headlessly through `vibe-html-render` (native/vibe-html),
 * compute per-edition SSIM and MAE against live `vibebox run --engine=native`
 * desktop captures, and stitch the 9 renders into a 3x3 labeled collage PNG.
 *
 * Pure Node.js (zero external npm dependencies).
 *
 * Outputs:
 *   replays/html-desktops/<edition>.html
 *   /home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65/vibe-html-all-editions-collage.png
 *   /tmp/vibe-html-all-editions-collage.png
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const INDEX_PATH = path.join(REPO_ROOT, 'replays', 'index.json');
const HTML_OUT_DIR = path.join(REPO_ROOT, 'replays', 'html-desktops');

const DEFAULT_OUTPUTS = [
	'/home/dev/.gemini/antigravity/brain/d02e8dfa-ffb7-4737-905a-0b3ab7206e65/vibe-html-all-editions-collage.png',
	'/tmp/vibe-html-all-editions-collage.png',
];

const COLLAGE_EDITIONS = [
	'win31',
	'win95',
	'win98',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

const PRESET_MAP = {
	win31: 'win31',
	win95: 'win95',
	win98: 'win98',
	win2k: 'win2k',
	winxp: 'winxp',
	win7: 'tiny7',
	win81: 'tiny81',
	win10: 'tiny10',
	win11: 'tiny11',
};

const DESKTOP_W = 1024;
const DESKTOP_H = 768;

const COLS = 3;
const ROWS = 3;
const CELL_IMG_W = 512;
const CELL_IMG_H = 384;
const BANNER_H = 26;
const CELL_W = CELL_IMG_W;
const CELL_H = BANNER_H + CELL_IMG_H;
const HEADER_H = 38;
const PAD = 12;
const GAP = 12;
const CANVAS_W = PAD * 2 + COLS * CELL_W + (COLS - 1) * GAP;
const CANVAS_H = HEADER_H + PAD * 2 + ROWS * CELL_H + (ROWS - 1) * GAP;

// 5x7 ASCII bitmap font (each glyph is 7 rows of 5-bit patterns).
const FONT_5X7 = {
	' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
	'!': [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
	'#': [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
	'%': [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
	'(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
	')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
	'+': [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
	',': [0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x08],
	'-': [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
	'.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
	'/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
	':': [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
	'|': [0x04, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
	'[': [0x0e, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0e],
	']': [0x0e, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0e],
	'_': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
	'0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
	'1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
	'2': [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
	'3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
	'4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
	'5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
	'6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
	'7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
	'8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
	'9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
	A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
	B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
	C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
	D: [0x1c, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1c],
	E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
	F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
	G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
	H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
	I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
	J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
	K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
	L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
	M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
	N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
	O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
	P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
	Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
	R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
	S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
	T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
	U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
	V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
	W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
	X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
	Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
	Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
	a: [0x00, 0x00, 0x0e, 0x01, 0x0f, 0x11, 0x0f],
	b: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x1e],
	c: [0x00, 0x00, 0x0f, 0x10, 0x10, 0x10, 0x0f],
	d: [0x01, 0x01, 0x0f, 0x11, 0x11, 0x11, 0x0f],
	e: [0x00, 0x00, 0x0e, 0x11, 0x1f, 0x10, 0x0e],
	f: [0x06, 0x08, 0x1e, 0x08, 0x08, 0x08, 0x08],
	g: [0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x0e],
	h: [0x10, 0x10, 0x1e, 0x11, 0x11, 0x11, 0x11],
	i: [0x04, 0x00, 0x0c, 0x04, 0x04, 0x04, 0x0e],
	j: [0x02, 0x00, 0x06, 0x02, 0x02, 0x12, 0x0c],
	k: [0x10, 0x10, 0x12, 0x14, 0x18, 0x14, 0x12],
	l: [0x0c, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
	m: [0x00, 0x00, 0x1a, 0x15, 0x15, 0x11, 0x11],
	n: [0x00, 0x00, 0x1e, 0x11, 0x11, 0x11, 0x11],
	o: [0x00, 0x00, 0x0e, 0x11, 0x11, 0x11, 0x0e],
	p: [0x00, 0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10],
	q: [0x00, 0x0f, 0x11, 0x11, 0x0f, 0x01, 0x01],
	r: [0x00, 0x00, 0x16, 0x19, 0x10, 0x10, 0x10],
	s: [0x00, 0x00, 0x0f, 0x10, 0x0e, 0x01, 0x1e],
	t: [0x08, 0x08, 0x1e, 0x08, 0x08, 0x09, 0x06],
	u: [0x00, 0x00, 0x11, 0x11, 0x11, 0x13, 0x0d],
	v: [0x00, 0x00, 0x11, 0x11, 0x11, 0x0a, 0x04],
	w: [0x00, 0x00, 0x11, 0x11, 0x15, 0x15, 0x0a],
	x: [0x00, 0x00, 0x11, 0x0a, 0x04, 0x0a, 0x11],
	y: [0x00, 0x11, 0x11, 0x11, 0x0f, 0x01, 0x0e],
	z: [0x00, 0x00, 0x1f, 0x02, 0x04, 0x08, 0x1f],
};

function resolveVibeboxBin() {
	const localBin = path.join(os.homedir(), '.local', 'bin', 'vibebox');
	if (fs.existsSync(localBin)) return localBin;
	return 'vibebox';
}

function resolveVibeHtmlRenderBin() {
	const cached = path.join(os.homedir(), '.cache', 'vibenative-build', 'html', 'build', 'vibe-html-render');
	if (fs.existsSync(cached)) return cached;
	throw new Error(`Missing vibe-html-render binary at ${cached}`);
}

const NT51_LUNA_BLUE_DIR = '/home/dev/src/NT5.1/Source/XPSP1/NT/shell/themes/themedir/luna/blue';
const REAL_ASSETS_DIR = path.join(REPO_ROOT, 'public', 'icons', 'windows-real');

function assetUrl(relUnderReal) {
	return `windows-real/${relUnderReal}`;
}

function liveUtcClockStrings() {
	const now = new Date();
	const h24 = now.getUTCHours();
	const m = now.getUTCMinutes();
	const ampm = h24 >= 12 ? 'PM' : 'AM';
	const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
	const timeStr = `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
	const dateStr = `${now.getUTCMonth() + 1}/${now.getUTCDate()}/${now.getUTCFullYear()}`;
	return { timeStr, dateStr };
}

function escapeHtml(s) {
	return String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function pngDataUri(width, height, rgba) {
	return `data:image/png;base64,${encodePng(width, height, rgba).toString('base64')}`;
}

function tintedAssetDataUri(relUnderReal, rgb) {
	const fullPath = path.join(REAL_ASSETS_DIR, relUnderReal);
	if (!fs.existsSync(fullPath)) return assetUrl(relUnderReal);
	const img = decodePng(fs.readFileSync(fullPath));
	const out = new Uint8Array(img.data.length);
	const [tr, tg, tb] = rgb;
	for (let i = 0; i < img.data.length; i += 4) {
		const a = img.data[i + 3];
		out[i] = tr;
		out[i + 1] = tg;
		out[i + 2] = tb;
		out[i + 3] = a;
	}
	return pngDataUri(img.width, img.height, out);
}

function loadBmpFrame0DataUri(bmpPath, frameCount, chromaRgb, maxH) {
	if (!fs.existsSync(bmpPath)) return null;
	const buf = fs.readFileSync(bmpPath);
	if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) return null;
	const dataOffset = buf.readUInt32LE(10);
	const w = buf.readInt32LE(18);
	const rawH = buf.readInt32LE(22);
	const bpp = buf.readUInt16LE(28);
	const compression = buf.readUInt32LE(30);
	if (w <= 0 || rawH === 0 || (bpp !== 24 && bpp !== 32) || compression !== 0) return null;
	const topDown = rawH < 0;
	const fullH = Math.abs(rawH);
	const frameH = Math.min(Math.floor(fullH / frameCount), maxH || fullH);
	const bytesPerPx = bpp >> 3;
	const rowStride = ((w * bytesPerPx + 3) & ~3);
	const out = new Uint8Array(w * frameH * 4);
	for (let y = 0; y < frameH; y++) {
		const srcY = topDown ? y : fullH - 1 - y;
		const srcRow = dataOffset + srcY * rowStride;
		for (let x = 0; x < w; x++) {
			const s = srcRow + x * bytesPerPx;
			const b = buf[s];
			const g = buf[s + 1];
			const r = buf[s + 2];
			const a = bytesPerPx === 4 ? buf[s + 3] : 255;
			const d = (y * w + x) * 4;
			if (chromaRgb && r === chromaRgb[0] && g === chromaRgb[1] && b === chromaRgb[2]) {
				out[d] = 0;
				out[d + 1] = 0;
				out[d + 2] = 0;
				out[d + 3] = 0;
			} else {
				out[d] = r;
				out[d + 1] = g;
				out[d + 2] = b;
				out[d + 3] = a;
			}
		}
	}
	return pngDataUri(w, frameH, out);
}

function buildXpWavingFlagDataUri() {
	const w = 18;
	const h = 18;
	const rgba = new Uint8Array(w * h * 4);
	const panes = [
		{ x0: 1, x1: 8, y0: 2, y1: 8, rgb: [242, 80, 34] },
		{ x0: 10, x1: 17, y0: 3, y1: 9, rgb: [127, 186, 0] },
		{ x0: 1, x1: 8, y0: 10, y1: 16, rgb: [0, 164, 239] },
		{ x0: 10, x1: 17, y0: 11, y1: 17, rgb: [255, 185, 0] },
	];
	for (const p of panes) {
		for (let y = p.y0; y < p.y1; y++) {
			for (let x = p.x0; x < p.x1; x++) {
				const wave = Math.round(Math.sin(((x - 1) / 16) * Math.PI * 1.4) * 0.9);
				const py = y + wave;
				if (py < 0 || py >= h) continue;
				const o = (py * w + x) * 4;
				rgba[o] = p.rgb[0];
				rgba[o + 1] = p.rgb[1];
				rgba[o + 2] = p.rgb[2];
				rgba[o + 3] = 255;
			}
		}
	}
	return pngDataUri(w, h, rgba);
}

function buildModernTiltedFlagDataUri(rgb) {
	const w = 16;
	const h = 16;
	const rgba = new Uint8Array(w * h * 4);
	const [r, g, b] = rgb;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const tx = x + 0.5;
			const ty = y + 0.5;
			// Perspective trapezoid matching Windows 8.1/10 taskbar logo
			const topEdge = 2.6 - (tx / w) * 2.2;
			const botEdge = 13.4 + (tx / w) * 2.2;
			const inX = tx >= 0.5 && tx <= 15.5 && !(tx >= 6.4 && tx <= 7.8);
			const inY = ty >= topEdge && ty <= botEdge && !(ty >= 7.3 && ty <= 8.7);
			if (inX && inY) {
				const o = (y * w + x) * 4;
				rgba[o] = r;
				rgba[o + 1] = g;
				rgba[o + 2] = b;
				rgba[o + 3] = 255;
			}
		}
	}
	return pngDataUri(w, h, rgba);
}

function buildWin11LogoDataUri() {
	const w = 20;
	const h = 20;
	const rgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			if (x === 9 || x === 10 || y === 9 || y === 10) continue;
			const t = (x + y) / (w + h - 2);
			const r = Math.round(76 * (1 - t) + 0 * t);
			const g = Math.round(194 * (1 - t) + 120 * t);
			const b = Math.round(255 * (1 - t) + 212 * t);
			const o = (y * w + x) * 4;
			rgba[o] = r;
			rgba[o + 1] = g;
			rgba[o + 2] = b;
			rgba[o + 3] = 255;
		}
	}
	return pngDataUri(w, h, rgba);
}

function renderDesktopIconsHtml(icons, opts = {}) {
	const startX = opts.startX ?? 12;
	const startY = opts.startY ?? 10;
	const stepY = opts.stepY ?? 86;
	const iconSize = opts.iconSize ?? 32;
	const labelClass = opts.labelClass ?? 'icon-label';
	return icons
		.map((ic, idx) => {
			const top = startY + idx * stepY;
			return `<div class="desktop-icon" style="left:${startX}px;top:${top}px;">
				<img class="icon-img" src="${assetUrl(ic.icon)}" width="${iconSize}" height="${iconSize}" alt="" />
				<div class="${labelClass}">${escapeHtml(ic.label)}</div>
			</div>`;
		})
		.join('\n');
}

function buildWin31Html() {
	const mainIcons = [
		{ label: 'File Manager', icon: 'win31/file-manager.png' },
		{ label: 'Control Panel', icon: 'win31/control-panel.png' },
		{ label: 'Print Manager', icon: 'win31/printer.png' },
		{ label: 'Clipboard Viewer', icon: 'win31/clipboard.png' },
		{ label: 'MS-DOS Prompt', icon: 'win31/ms-dos.png' },
		{ label: 'Windows Setup', icon: 'win31/setup.png' },
		{ label: 'PIF Editor', icon: 'win31/pifedit.png' },
		{ label: 'Read Me', icon: 'win31/write.png' },
	];
	const groupIcons = [
		{ label: 'Accessories', icon: 'win31/progman-group.png' },
		{ label: 'Games', icon: 'win31/progman-group.png' },
		{ label: 'StartUp', icon: 'win31/progman-group.png' },
	];

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 1024px;
	height: 768px;
	overflow: hidden;
	background: #c0c0c0;
	font-family: "Liberation Sans", sans-serif;
	user-select: none;
}
.progman {
	position: absolute;
	left: 142px;
	top: 124px;
	width: 740px;
	height: 520px;
	background: #ffffff;
	border: 1px solid #000000;
	box-shadow:
		inset 0 0 0 1px #c0c0c0,
		inset 0 0 0 3px #c0c0c0,
		inset 0 0 0 4px #000000;
	display: flex;
	flex-direction: column;
	padding: 3px;
}
.titlebar {
	height: 19px;
	background: #000080;
	color: #ffffff;
	display: flex;
	align-items: center;
	justify-content: space-between;
	border-bottom: 1px solid #000000;
	font-size: 12px;
	font-weight: 700;
}
.sysbtn {
	width: 18px;
	height: 18px;
	background: #c0c0c0;
	border-right: 1px solid #000000;
	display: flex;
	align-items: center;
	justify-content: center;
}
.sysbtn-bar {
	width: 10px;
	height: 3px;
	background: #ffffff;
	border: 1px solid #000000;
}
.title-text {
	flex: 1;
	text-align: center;
	letter-spacing: 0.2px;
}
.winbtns {
	display: flex;
	height: 18px;
}
.wbtn {
	width: 18px;
	height: 18px;
	background: #c0c0c0;
	border-left: 1px solid #000000;
	box-shadow: inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080;
	display: flex;
	align-items: center;
	justify-content: center;
	color: #000000;
	font-size: 9px;
}
.menubar {
	height: 19px;
	background: #ffffff;
	border-bottom: 1px solid #000000;
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 0 8px;
	font-size: 12px;
	color: #000000;
}
.mdi-workspace {
	flex: 1;
	position: relative;
	background: #ffffff;
	padding: 6px;
}
.mdi-child {
	position: absolute;
	left: 9px;
	top: 8px;
	width: 440px;
	height: 220px;
	background: #ffffff;
	border: 1px solid #000000;
	display: flex;
	flex-direction: column;
}
.mdi-child .titlebar {
	height: 18px;
	font-size: 11px;
	padding-left: 8px;
	justify-content: flex-start;
}
.mdi-grid {
	flex: 1;
	display: flex;
	flex-wrap: wrap;
	align-content: flex-start;
	padding: 10px 8px;
	gap: 8px 6px;
}
.pm-item {
	width: 78px;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
}
.pm-item img {
	width: 24px;
	height: 24px;
	image-rendering: pixelated;
	margin-bottom: 4px;
}
.pm-label {
	font-size: 10px;
	line-height: 12px;
	color: #000000;
}
.mdi-groups {
	position: absolute;
	left: 14px;
	bottom: 10px;
	display: flex;
	gap: 18px;
}
.pm-group {
	width: 72px;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
}
.pm-group img {
	width: 24px;
	height: 24px;
	image-rendering: pixelated;
	margin-bottom: 3px;
}
</style>
</head>
<body>
<div class="progman">
	<div class="titlebar">
		<div class="sysbtn"><div class="sysbtn-bar"></div></div>
		<div class="title-text">Program Manager</div>
		<div class="winbtns">
			<div class="wbtn">&#9660;</div>
			<div class="wbtn">&#9650;</div>
		</div>
	</div>
	<div class="titlebar" style="height:20px;justify-content:flex-start;">
		<div class="sysbtn"><div class="sysbtn-bar"></div></div>
		<div style="padding-left:8px;font-size:12px;font-weight:700;">Program Manager</div>
	</div>
	<div class="menubar">
		<span>File</span>
		<span>Options</span>
		<span>Window</span>
		<span>Help</span>
	</div>
	<div class="mdi-workspace">
		<div class="mdi-child">
			<div class="titlebar">
				<span>Main</span>
			</div>
			<div class="mdi-grid">
				${mainIcons
					.map(
						(ic, idx) => `<div class="pm-item"><img src="${assetUrl(ic.icon)}" width="24" height="24" alt="" /><div class="pm-label"${idx === 0 ? ' style="background:#000080;color:#ffffff;padding:0 3px;"' : ''}>${escapeHtml(ic.label)}</div></div>`,
					)
					.join('\n')}
			</div>
		</div>
		<div class="mdi-groups">
			${groupIcons
				.map(
					(ic) => `<div class="pm-group"><img src="${assetUrl(ic.icon)}" width="24" height="24" alt="" /><div class="pm-label">${escapeHtml(ic.label)}</div></div>`,
				)
				.join('\n')}
		</div>
	</div>
</div>
</body>
</html>`;
}

function buildClassicHtml(edition) {
	const isWin2k = edition === 'win2k';
	const isWin98 = edition === 'win98';
	const bgHex = isWin2k ? '#55aaaa' : '#008080';
	const tbBg = isWin2k ? '#c3c7cb' : '#c0c0c0';
	const iconSet = isWin2k ? 'win2k' : isWin98 ? 'win98' : 'win95';
	const startBtnW = isWin2k ? 55 : 54;

	const icons = isWin2k
		? [
				{ label: 'My Documents', icon: 'win2k/my-documents-32.png' },
				{ label: 'My Computer', icon: 'win2k/computer-32.png' },
				{ label: 'My Network Places', icon: 'win2k/network-32.png' },
				{ label: 'Recycle Bin', icon: 'win2k/recycle-bin-32.png' },
				{ label: 'Internet Explorer', icon: 'win2k/iexplore-32.png' },
			]
		: [
				{ label: 'My Computer', icon: `${iconSet}/computer-32.png` },
				{ label: 'My Documents', icon: isWin98 ? 'win98/my-documents-32.png' : 'win95/folder-32.png' },
				{ label: 'Recycle Bin', icon: `${iconSet}/recycle-bin-32.png` },
				{ label: 'Internet Explorer', icon: `${iconSet}/iexplore-32.png` },
			];

	const hasQuickLaunch = isWin2k;
	const { timeStr } = liveUtcClockStrings();

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 1024px;
	height: 768px;
	overflow: hidden;
	background: ${bgHex};
	font-family: "Liberation Sans", sans-serif;
	position: relative;
}
.desktop-icon {
	position: absolute;
	width: 75px;
	height: 75px;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
	padding-top: 4px;
}
.icon-img {
	width: 32px;
	height: 32px;
	image-rendering: pixelated;
	margin-bottom: 4px;
}
.icon-label {
	font-size: 11px;
	line-height: 13px;
	color: #ffffff;
	max-width: 72px;
}
.taskbar {
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: 28px;
	background: ${tbBg};
	border-top: 1px solid ${tbBg};
	box-shadow: inset 0 1px 0 #ffffff;
	display: flex;
	align-items: center;
	padding: 3px 2px 2px 2px;
	justify-content: space-between;
}
.tb-left {
	display: flex;
	align-items: center;
	gap: 3px;
	height: 100%;
}
.start-btn {
	width: ${startBtnW}px;
	height: 22px;
	padding: 0 4px 0 3px;
	background: ${tbBg};
	border: 1px solid #000000;
	border-top-color: #ffffff;
	border-left-color: #ffffff;
	box-shadow: inset 1px 1px 0 #dfdfdf, inset -1px -1px 0 #808080;
	display: flex;
	align-items: center;
	gap: 3px;
	font-size: 11px;
	font-weight: 700;
	color: #000000;
}
.start-btn img {
	width: 16px;
	height: 16px;
	image-rendering: pixelated;
}
.tb-sep {
	width: 2px;
	height: 22px;
	border-left: 1px solid #868a8e;
	border-right: 1px solid #ffffff;
	margin-left: 1px;
}
.tb-grip {
	width: 3px;
	height: 18px;
	background: ${tbBg};
	border-top: 1px solid #ffffff;
	border-left: 1px solid #ffffff;
	border-right: 1px solid #868a8e;
	border-bottom: 1px solid #868a8e;
	margin: 0 2px;
}
.ql-bar {
	display: flex;
	align-items: center;
	gap: 7px;
	padding: 0 4px;
}
.ql-bar img {
	width: 16px;
	height: 16px;
	image-rendering: pixelated;
}
.tray {
	height: 22px;
	min-width: ${isWin2k ? 71 : 114}px;
	padding: 0 8px 0 6px;
	border: 1px solid #808080;
	border-right-color: #ffffff;
	border-bottom-color: #ffffff;
	display: flex;
	align-items: center;
	justify-content: ${isWin2k ? 'center' : 'space-between'};
	gap: 5px;
	font-size: 11px;
	color: #000000;
}
.tray-icons {
	display: flex;
	align-items: center;
	gap: 4px;
}
.tray-icons img {
	width: 16px;
	height: 16px;
	image-rendering: pixelated;
}
</style>
</head>
<body>
${renderDesktopIconsHtml(icons, { stepY: isWin2k ? 75 : 86 })}
<div class="taskbar">
	<div class="tb-left">
		<div class="start-btn">
			<img src="${assetUrl(`${iconSet}/start-flag.png`)}" width="16" height="16" alt="" />
			<span>Start</span>
		</div>
		<div class="tb-sep"></div>
		<div class="tb-grip"></div>
		${
			hasQuickLaunch
				? `<div class="ql-bar">
			<img src="${assetUrl(`${iconSet}/desktop-16.png`)}" width="16" height="16" alt="" />
			<img src="${assetUrl(`${iconSet}/iexplore-16.png`)}" width="16" height="16" alt="" />
			<img src="${assetUrl(`${iconSet}/explorer-16.png`)}" width="16" height="16" alt="" />
		</div>
		<div class="tb-sep"></div>`
				: ''
		}
	</div>
	<div class="tray">
		${
			isWin2k
				? ''
				: `<div class="tray-icons">
			<img src="${assetUrl(`${iconSet}/network-16.png`)}" width="16" height="16" alt="" />
			<img src="${assetUrl(`${iconSet}/volume-16.png`)}" width="16" height="16" alt="" />
		</div>`
		}
		<span>${escapeHtml(timeStr)}</span>
	</div>
</div>
</body>
</html>`;
}

function buildWinXpHtml() {
	const { timeStr } = liveUtcClockStrings();
	const icons = [
		{ label: 'My Computer', icon: 'winxp/computer.png' },
		{ label: 'My Documents', icon: 'winxp/folder.png' },
		{ label: 'Recycle Bin', icon: 'winxp/recycle-bin-empty.png' },
		{ label: 'Internet Explorer', icon: 'winxp/browser.png' },
	];

	const startBtnSprite = loadBmpFrame0DataUri(
		path.join(NT51_LUNA_BLUE_DIR, 'startbutton.bmp'),
		3,
		[255, 0, 255],
		30,
	);
	const taskbarBgSprite = loadBmpFrame0DataUri(
		path.join(NT51_LUNA_BLUE_DIR, 'taskbarbackground.bmp'),
		1,
		null,
		30,
	);
	const taskbarTraySprite = loadBmpFrame0DataUri(
		path.join(NT51_LUNA_BLUE_DIR, 'taskbartray.bmp'),
		1,
		[255, 0, 0],
		30,
	);
	const xpFlagUri = buildXpWavingFlagDataUri();
	const wifiWhiteUri = tintedAssetDataUri('win7/wifi-tray.png', [255, 255, 255]);
	const volWhiteUri = tintedAssetDataUri('win7/volume-tray.png', [255, 255, 255]);

	const taskbarBgCss = taskbarBgSprite
		? `url("${taskbarBgSprite}") 0 0 / 100% 30px no-repeat`
		: `linear-gradient(180deg,
		#3168d5 0%,
		#307be5 12%,
		#2359d6 22%,
		#225ad9 45%,
		#245edc 70%,
		#2663e0 86%,
		#235bd9 100%)`;

	const startBtnBgCss = startBtnSprite
		? `url("${startBtnSprite}") 0 0 / 98px 30px no-repeat`
		: `linear-gradient(180deg,
		#3d9d3d 0%,
		#5bb95b 12%,
		#389538 30%,
		#298229 78%,
		#1f751f 100%)`;

	const trayBgCss = taskbarTraySprite
		? `url("${taskbarTraySprite}") 0 0 / 100% 30px no-repeat`
		: `linear-gradient(180deg,
		#095bc9 0%,
		#19a1f3 10%,
		#1290e8 30%,
		#0f8eea 75%,
		#0f9eee 100%)`;

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 1024px;
	height: 768px;
	overflow: hidden;
	background: #2b4b84 url("${assetUrl('wallpapers/winxp-bliss.jpg')}") center center / cover no-repeat;
	font-family: "Liberation Sans", sans-serif;
	position: relative;
}
.desktop-icon {
	position: absolute;
	width: 75px;
	height: 75px;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
	padding-top: 4px;
}
.icon-img {
	width: 32px;
	height: 32px;
	margin-bottom: 4px;
}
.icon-label {
	font-size: 11px;
	line-height: 13px;
	color: #ffffff;
	text-shadow: 0 1px 2px rgba(0, 0, 0, 0.72);
	max-width: 72px;
}
.taskbar {
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: 30px;
	background: ${taskbarBgCss};
	display: flex;
	align-items: center;
	justify-content: space-between;
}
.tb-left {
	display: flex;
	align-items: center;
	height: 100%;
	gap: 8px;
}
.start-btn {
	width: 98px;
	height: 30px;
	background: ${startBtnBgCss};
	display: flex;
	align-items: center;
	padding-left: 10px;
	gap: 7px;
	color: #ffffff;
	font-size: 15px;
	font-weight: 700;
	font-style: italic;
	text-shadow: 1px 1px 1px rgba(69, 76, 16, 0.88);
}
.start-btn img {
	width: 18px;
	height: 18px;
}
.ql-bar {
	display: flex;
	align-items: center;
	gap: 10px;
	padding-left: 6px;
}
.ql-bar img {
	width: 16px;
	height: 16px;
}
.ql-sep {
	width: 2px;
	height: 20px;
	border-left: 1px solid rgba(16, 56, 148, 0.86);
	border-right: 1px solid rgba(82, 148, 248, 0.7);
	margin-left: 4px;
}
.tray {
	height: 30px;
	min-width: 128px;
	padding: 0 10px 0 22px;
	background: ${trayBgCss};
	display: flex;
	align-items: center;
	justify-content: flex-end;
	gap: 5px;
	color: #ffffff;
	font-size: 11px;
	text-shadow: 0 1px 1px rgba(11, 58, 112, 0.75);
}
.tray img {
	width: 16px;
	height: 16px;
}
</style>
</head>
<body>
${renderDesktopIconsHtml(icons, { stepY: 86 })}
<div class="taskbar">
	<div class="tb-left">
		<div class="start-btn">
			<img src="${xpFlagUri}" width="18" height="18" alt="" />
			<span>start</span>
		</div>
		<div class="ql-bar">
			<img src="${assetUrl('winxp/explorer.png')}" width="16" height="16" alt="" />
			<img src="${assetUrl('winxp/browser.png')}" width="16" height="16" alt="" />
			<img src="${assetUrl('winxp/cmd.png')}" width="16" height="16" alt="" />
		</div>
		<div class="ql-sep"></div>
	</div>
	<div class="tray">
		<img src="${wifiWhiteUri}" width="16" height="16" alt="" />
		<img src="${volWhiteUri}" width="16" height="16" alt="" />
		<span style="margin-left:3px;">${escapeHtml(timeStr)}</span>
	</div>
</div>
</body>
</html>`;
}

function buildWin7Html() {
	const { timeStr, dateStr } = liveUtcClockStrings();
	const icons = [
		{ label: 'Computer', icon: 'win7/computer.png' },
		{ label: 'Recycle Bin', icon: 'win7/recycle-bin-empty.png' },
		{ label: 'Command Prompt', icon: 'win7/cmd.png' },
		{ label: 'Notepad', icon: 'win7/notepad.png' },
		{ label: 'Task Manager', icon: 'win7/taskmgr.png' },
	];

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 1024px;
	height: 768px;
	overflow: hidden;
	background: #0d4b8c url("${assetUrl('wallpapers/win7-img0.jpg')}") center center / cover no-repeat;
	font-family: "Liberation Sans", sans-serif;
	position: relative;
}
.desktop-icon {
	position: absolute;
	width: 75px;
	height: 75px;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
	padding-top: 4px;
}
.icon-img {
	width: 32px;
	height: 32px;
	margin-bottom: 4px;
}
.icon-label {
	font-size: 11px;
	line-height: 13px;
	color: #ffffff;
	text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85), 0 0 3px rgba(0, 0, 0, 0.7);
	max-width: 72px;
}
.taskbar {
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: 40px;
	background: linear-gradient(180deg,
		rgba(20, 62, 98, 0.72) 0%,
		rgba(24, 68, 108, 0.75) 50%,
		rgba(22, 64, 100, 0.78) 100%);
	border-top: 1px solid #081a27;
	box-shadow: inset 0 1px 0 rgba(186, 224, 250, 0.55);
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding-left: 7px;
}
.tb-left {
	display: flex;
	align-items: center;
	gap: 4px;
	height: 100%;
}
.start-orb {
	width: 48px;
	height: 40px;
	display: flex;
	align-items: center;
	justify-content: center;
	margin-right: 6px;
}
.start-orb img {
	width: 40px;
	height: 40px;
}
.pin-btn {
	width: 58px;
	height: 38px;
	display: flex;
	align-items: center;
	justify-content: center;
	border-radius: 3px;
}
.pin-btn img {
	width: 32px;
	height: 32px;
}
.tb-right {
	display: flex;
	align-items: center;
	height: 100%;
	gap: 8px;
}
.tray-icons {
	display: flex;
	align-items: center;
	gap: 8px;
}
.tray-icons img {
	width: 16px;
	height: 16px;
}
.clock {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	padding: 0 8px;
	color: #ffffff;
	font-size: 11px;
	line-height: 14px;
	text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
}
.show-desktop {
	width: 14px;
	height: 100%;
	border-left: 1px solid rgba(255, 255, 255, 0.45);
	background: linear-gradient(180deg, rgba(255, 255, 255, 0.22) 0%, rgba(255, 255, 255, 0.06) 100%);
}
</style>
</head>
<body>
${renderDesktopIconsHtml(icons, { stepY: 86 })}
<div class="taskbar">
	<div class="tb-left">
		<div class="start-orb">
			<img src="${assetUrl('win7-aero/start-orb-normal.png')}" width="40" height="40" alt="" />
		</div>
		<div class="pin-btn"><img src="${assetUrl('win7/browser.png')}" width="32" height="32" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win7/explorer.png')}" width="32" height="32" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win7/notepad.png')}" width="32" height="32" alt="" /></div>
	</div>
	<div class="tb-right">
		<div class="tray-icons">
			<img src="${assetUrl('common/tray-chevron-light.png')}" width="14" height="14" alt="" />
			<img src="${assetUrl('win7/wifi-tray.png')}" width="16" height="16" alt="" />
			<img src="${assetUrl('win7/volume-tray.png')}" width="16" height="16" alt="" />
		</div>
		<div class="clock">
			<span>${escapeHtml(timeStr)}</span>
			<span>${escapeHtml(dateStr)}</span>
		</div>
		<div class="show-desktop"></div>
	</div>
</div>
</body>
</html>`;
}

function buildWin81Html() {
	const { timeStr, dateStr } = liveUtcClockStrings();
	const icons = [
		{ label: 'This PC', icon: 'win81/computer.png' },
		{ label: 'Recycle Bin', icon: 'win81/recycle-bin-empty.png' },
		{ label: 'Command Prompt', icon: 'win81/cmd.png' },
		{ label: 'Notepad', icon: 'win81/notepad.png' },
	];
	const flagUri = buildModernTiltedFlagDataUri([255, 255, 255]);

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 1024px;
	height: 768px;
	overflow: hidden;
	background: #201a16 url("${assetUrl('wallpapers/win81-img0.jpg')}") center center / cover no-repeat;
	font-family: "Liberation Sans", sans-serif;
	position: relative;
}
.desktop-icon {
	position: absolute;
	width: 75px;
	height: 75px;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
	padding-top: 4px;
}
.icon-img {
	width: 32px;
	height: 32px;
	margin-bottom: 4px;
}
.icon-label {
	font-size: 11px;
	line-height: 13px;
	color: #ffffff;
	text-shadow: 0 1px 3px rgba(0, 0, 0, 0.9), 0 0 3px rgba(0, 0, 0, 0.8);
	max-width: 72px;
}
.taskbar {
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: 40px;
	background: rgba(30, 30, 30, 0.886);
	border-top: 1px solid rgba(255, 255, 255, 0.11);
	display: flex;
	align-items: center;
	justify-content: space-between;
}
.tb-left {
	display: flex;
	align-items: center;
	height: 100%;
}
.start-btn {
	width: 48px;
	height: 40px;
	margin-right: 4px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.start-btn img {
	width: 16px;
	height: 16px;
}
.pin-btn {
	width: 44px;
	height: 40px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.pin-btn img {
	width: 24px;
	height: 24px;
}
.tb-right {
	display: flex;
	align-items: center;
	height: 100%;
	gap: 8px;
}
.tray-icons {
	display: flex;
	align-items: center;
	gap: 8px;
}
.tray-icons img {
	width: 16px;
	height: 16px;
}
.clock {
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	padding: 0 8px;
	color: #ffffff;
	font-size: 11px;
	line-height: 14px;
}
.show-desktop {
	width: 6px;
	height: 100%;
	border-left: 1px solid #404040;
}
</style>
</head>
<body>
${renderDesktopIconsHtml(icons, { stepY: 86 })}
<div class="taskbar">
	<div class="tb-left">
		<div class="start-btn">
			<img src="${flagUri}" width="16" height="16" alt="" />
		</div>
		<div class="pin-btn"><img src="${assetUrl('win81/explorer.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win81/notepad.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win81/cmd.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win81/taskmgr.png')}" width="24" height="24" alt="" /></div>
	</div>
	<div class="tb-right">
		<div class="tray-icons">
			<img src="${assetUrl('common/tray-chevron-light.png')}" width="14" height="14" alt="" />
			<img src="${assetUrl('win81/wifi-tray.png')}" width="16" height="16" alt="" />
			<img src="${assetUrl('win81/volume-tray.png')}" width="16" height="16" alt="" />
		</div>
		<div class="clock">
			<span>${escapeHtml(timeStr)}</span>
			<span>${escapeHtml(dateStr)}</span>
		</div>
		<div class="show-desktop"></div>
	</div>
</div>
</body>
</html>`;
}

function buildWin10Html() {
	const { timeStr, dateStr } = liveUtcClockStrings();
	const icons = [
		{ label: 'This PC', icon: 'win10/computer.png' },
		{ label: 'Recycle Bin', icon: 'win10/recycle-bin-empty.png' },
		{ label: 'Command Prompt', icon: 'win10/cmd.png' },
		{ label: 'Notepad', icon: 'win10/notepad.png' },
	];
	const flagUri = buildModernTiltedFlagDataUri([255, 255, 255]);
	const taskViewLightUri = tintedAssetDataUri('common/task-view.png', [238, 240, 244]);

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 1024px;
	height: 768px;
	overflow: hidden;
	background: #003a70 url("${assetUrl('wallpapers/win10-img0.jpg')}") center center / cover no-repeat;
	font-family: "Liberation Sans", sans-serif;
	position: relative;
}
.desktop-icon {
	position: absolute;
	width: 75px;
	height: 75px;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
	padding-top: 4px;
}
.icon-img {
	width: 32px;
	height: 32px;
	margin-bottom: 4px;
}
.icon-label {
	font-size: 11px;
	line-height: 13px;
	color: #ffffff;
	text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85), 0 0 3px rgba(0, 0, 0, 0.75);
	max-width: 72px;
}
.taskbar {
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: 40px;
	background: rgba(16, 16, 16, 0.925);
	border-top: 1px solid rgba(255, 255, 255, 0.08);
	display: flex;
	align-items: center;
	justify-content: space-between;
}
.tb-left {
	display: flex;
	align-items: center;
	height: 100%;
}
.start-btn {
	width: 48px;
	height: 40px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.start-btn img {
	width: 16px;
	height: 16px;
}
.search-box {
	width: 240px;
	height: 36px;
	margin: 2px 0;
	background: #ffffff;
	border: 1px solid #d9d9d9;
	display: flex;
	align-items: center;
	padding: 0 12px;
	gap: 10px;
	color: #5c5c5c;
	font-size: 13px;
}
.search-icon {
	width: 13px;
	height: 13px;
	border: 1.5px solid #383838;
	border-radius: 50%;
}
.task-view-btn {
	width: 48px;
	height: 40px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.task-view-btn img {
	width: 18px;
	height: 18px;
}
.pin-btn {
	width: 48px;
	height: 40px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.pin-btn img {
	width: 24px;
	height: 24px;
}
.tb-right {
	display: flex;
	align-items: center;
	height: 100%;
	gap: 8px;
}
.tray-icons {
	display: flex;
	align-items: center;
	gap: 8px;
}
.tray-icons img {
	width: 16px;
	height: 16px;
}
.clock {
	width: 68px;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	color: #ffffff;
	font-size: 11px;
	line-height: 13px;
}
.action-center {
	width: 40px;
	height: 40px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.ac-bubble {
	width: 15px;
	height: 12px;
	border: 1.5px solid #ffffff;
	border-radius: 1px;
}
.show-desktop {
	width: 6px;
	height: 100%;
	border-left: 1px solid #404040;
}
</style>
</head>
<body>
${renderDesktopIconsHtml(icons, { stepY: 86 })}
<div class="taskbar">
	<div class="tb-left">
		<div class="start-btn">
			<img src="${flagUri}" width="16" height="16" alt="" />
		</div>
		<div class="search-box">
			<div class="search-icon"></div>
			<span>Type here to search</span>
		</div>
		<div class="task-view-btn"><img src="${taskViewLightUri}" width="18" height="18" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win10/explorer.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win10/notepad.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win10/cmd.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win10/taskmgr.png')}" width="24" height="24" alt="" /></div>
	</div>
	<div class="tb-right">
		<div class="tray-icons">
			<img src="${assetUrl('common/tray-chevron-light.png')}" width="14" height="14" alt="" />
			<img src="${assetUrl('win10/wifi-tray.png')}" width="16" height="16" alt="" />
			<img src="${assetUrl('win10/volume-tray.png')}" width="16" height="16" alt="" />
		</div>
		<div class="clock">
			<span>${escapeHtml(timeStr)}</span>
			<span>${escapeHtml(dateStr)}</span>
		</div>
		<div class="action-center">
			<div class="ac-bubble"></div>
		</div>
		<div class="show-desktop"></div>
	</div>
</div>
</body>
</html>`;
}

function buildWin11Html() {
	const { timeStr, dateStr } = liveUtcClockStrings();
	const icons = [
		{ label: 'This PC', icon: 'win11/computer.png' },
		{ label: 'Recycle Bin', icon: 'win11/recycle-bin-empty.png' },
		{ label: 'Command Prompt', icon: 'win11/cmd.png' },
		{ label: 'Notepad', icon: 'win11/notepad.png' },
	];
	const win11LogoUri = buildWin11LogoDataUri();
	const taskViewDarkUri = tintedAssetDataUri('common/task-view.png', [36, 36, 36]);
	const wifiDarkUri = tintedAssetDataUri('win11/wifi-tray.png', [26, 26, 26]);
	const volDarkUri = tintedAssetDataUri('win11/volume-tray.png', [26, 26, 26]);

	return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 1024px;
	height: 768px;
	overflow: hidden;
	background: #c5dff8 url("${assetUrl('wallpapers/win11-img0.jpg')}") center center / cover no-repeat;
	font-family: "Liberation Sans", sans-serif;
	position: relative;
}
.desktop-icon {
	position: absolute;
	width: 75px;
	height: 75px;
	display: flex;
	flex-direction: column;
	align-items: center;
	text-align: center;
	padding-top: 4px;
}
.icon-img {
	width: 32px;
	height: 32px;
	margin-bottom: 4px;
}
.icon-label {
	font-size: 11px;
	line-height: 13px;
	color: #ffffff;
	text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85), 0 0 3px rgba(0, 0, 0, 0.75);
	max-width: 72px;
}
.taskbar {
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: 48px;
	background: #f3f3f3;
	border-top: 1px solid rgba(0, 0, 0, 0.08);
	display: flex;
	align-items: center;
	justify-content: center;
}
.tb-center {
	display: flex;
	align-items: center;
	gap: 4px;
}
.start-btn {
	width: 40px;
	height: 40px;
	margin-right: 2px;
	border-radius: 4px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.start-btn img {
	width: 20px;
	height: 20px;
}
.search-pill {
	width: 136px;
	height: 30px;
	margin-right: 2px;
	border-radius: 15px;
	background: #ffffff;
	border: 1px solid #8a8a8a;
	display: flex;
	align-items: center;
	padding: 0 10px;
	gap: 8px;
	color: #202020;
	font-size: 12px;
}
.search-icon {
	width: 12px;
	height: 12px;
	border: 1.5px solid #1a1a1a;
	border-radius: 50%;
}
.pin-btn {
	width: 40px;
	height: 40px;
	border-radius: 4px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.pin-btn img {
	width: 24px;
	height: 24px;
}
.task-view-btn {
	width: 40px;
	height: 40px;
	border-radius: 4px;
	display: flex;
	align-items: center;
	justify-content: center;
}
.task-view-btn img {
	width: 18px;
	height: 18px;
}
.tb-right {
	position: absolute;
	right: 12px;
	top: 0;
	bottom: 0;
	display: flex;
	align-items: center;
	gap: 12px;
}
.tray-icons {
	display: flex;
	align-items: center;
	gap: 12px;
}
.tray-icons img {
	width: 16px;
	height: 16px;
}
.clock {
	display: flex;
	flex-direction: column;
	align-items: flex-end;
	justify-content: center;
	color: #1a1a1a;
	font-size: 11px;
	line-height: 13px;
}
</style>
</head>
<body>
${renderDesktopIconsHtml(icons, { stepY: 86 })}
<div class="taskbar">
	<div class="tb-center">
		<div class="start-btn">
			<img src="${win11LogoUri}" width="20" height="20" alt="" />
		</div>
		<div class="search-pill">
			<div class="search-icon"></div>
			<span>Search</span>
		</div>
		<div class="task-view-btn"><img src="${taskViewDarkUri}" width="18" height="18" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win11/explorer.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win11/notepad.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win11/cmd.png')}" width="24" height="24" alt="" /></div>
		<div class="pin-btn"><img src="${assetUrl('win11/taskmgr.png')}" width="24" height="24" alt="" /></div>
	</div>
	<div class="tb-right">
		<div class="tray-icons">
			<img src="${assetUrl('common/tray-chevron-dark.png')}" width="14" height="14" alt="" />
			<img src="${wifiDarkUri}" width="16" height="16" alt="" />
			<img src="${volDarkUri}" width="16" height="16" alt="" />
		</div>
		<div class="clock">
			<span>${escapeHtml(timeStr)}</span>
			<span>${escapeHtml(dateStr)}</span>
		</div>
	</div>
</div>
</body>
</html>`;
}

function buildEditionHtml(edition) {
	switch (edition) {
		case 'win31':
			return buildWin31Html();
		case 'win95':
		case 'win98':
		case 'win2k':
			return buildClassicHtml(edition);
		case 'winxp':
			return buildWinXpHtml();
		case 'win7':
			return buildWin7Html();
		case 'win81':
			return buildWin81Html();
		case 'win10':
			return buildWin10Html();
		case 'win11':
			return buildWin11Html();
		default:
			throw new Error(`Unsupported edition: ${edition}`);
	}
}

function decodePng(buffer) {
	if (
		buffer.length < 24 ||
		buffer[0] !== 0x89 ||
		buffer[1] !== 0x50 ||
		buffer[2] !== 0x4e ||
		buffer[3] !== 0x47
	) {
		throw new Error('Invalid PNG signature');
	}
	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let palette = null;
	let trns = null;
	const idatChunks = [];

	while (offset + 8 <= buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const data = buffer.subarray(offset + 8, offset + 8 + length);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			bitDepth = data[8];
			colorType = data[9];
			if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth: ${bitDepth}`);
			if (data[12] !== 0) throw new Error(`Unsupported interlaced PNG: ${data[12]}`);
		} else if (type === 'PLTE') {
			palette = data;
		} else if (type === 'tRNS') {
			trns = data;
		} else if (type === 'IDAT') {
			idatChunks.push(data);
		} else if (type === 'IEND') {
			break;
		}
		offset += 12 + length;
	}

	let bpp = 0;
	if (colorType === 0) bpp = 1;
	else if (colorType === 2) bpp = 3;
	else if (colorType === 3) bpp = 1;
	else if (colorType === 4) bpp = 2;
	else if (colorType === 6) bpp = 4;
	else throw new Error(`Unsupported PNG color type: ${colorType}`);

	const raw = inflateSync(Buffer.concat(idatChunks));
	const stride = width * bpp;
	const out = new Uint8Array(width * height * 4);
	const prev = new Uint8Array(stride);
	const line = new Uint8Array(stride);

	for (let y = 0; y < height; y++) {
		const rowStart = y * (stride + 1);
		const filter = raw[rowStart];
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? line[x - bpp] : 0;
			const b = prev[x];
			const c = x >= bpp ? prev[x - bpp] : 0;
			let val = raw[rowStart + 1 + x];
			if (filter === 1) val += a;
			else if (filter === 2) val += b;
			else if (filter === 3) val += (a + b) >> 1;
			else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				val += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			line[x] = val & 0xff;
		}

		for (let x = 0; x < width; x++) {
			const dst = (y * width + x) * 4;
			if (colorType === 6) {
				const s = x * 4;
				out[dst] = line[s];
				out[dst + 1] = line[s + 1];
				out[dst + 2] = line[s + 2];
				out[dst + 3] = line[s + 3];
			} else if (colorType === 2) {
				const s = x * 3;
				out[dst] = line[s];
				out[dst + 1] = line[s + 1];
				out[dst + 2] = line[s + 2];
				out[dst + 3] = 255;
			} else if (colorType === 0) {
				const g = line[x];
				out[dst] = g;
				out[dst + 1] = g;
				out[dst + 2] = g;
				out[dst + 3] = 255;
			} else if (colorType === 4) {
				const s = x * 2;
				const g = line[s];
				out[dst] = g;
				out[dst + 1] = g;
				out[dst + 2] = g;
				out[dst + 3] = line[s + 1];
			} else if (colorType === 3) {
				const idx = line[x];
				out[dst] = palette ? palette[idx * 3] : 0;
				out[dst + 1] = palette ? palette[idx * 3 + 1] : 0;
				out[dst + 2] = palette ? palette[idx * 3 + 2] : 0;
				out[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
			}
		}
		prev.set(line);
	}

	return { width, height, data: out };
}

function resizeBilinear(img, dstW, dstH) {
	if (img.width === dstW && img.height === dstH) return img;
	const out = new Uint8Array(dstW * dstH * 4);
	const scaleX = img.width / dstW;
	const scaleY = img.height / dstH;
	const src = img.data;
	const srcW = img.width;
	const srcH = img.height;

	for (let y = 0; y < dstH; y++) {
		const fy = (y + 0.5) * scaleY - 0.5;
		const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(fy)));
		const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
		const wy = Math.max(0, Math.min(1, fy - y0));
		const wy0 = 1 - wy;

		for (let x = 0; x < dstW; x++) {
			const fx = (x + 0.5) * scaleX - 0.5;
			const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(fx)));
			const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
			const wx = Math.max(0, Math.min(1, fx - x0));
			const wx0 = 1 - wx;

			const i00 = (y0 * srcW + x0) * 4;
			const i10 = (y0 * srcW + x1) * 4;
			const i01 = (y1 * srcW + x0) * 4;
			const i11 = (y1 * srcW + x1) * 4;
			const dst = (y * dstW + x) * 4;

			for (let c = 0; c < 4; c++) {
				const top = src[i00 + c] * wx0 + src[i10 + c] * wx;
				const bot = src[i01 + c] * wx0 + src[i11 + c] * wx;
				out[dst + c] = Math.round(top * wy0 + bot * wy);
			}
		}
	}
	return { width: dstW, height: dstH, data: out };
}

function computeSsimAndMae(imgA, imgB) {
	if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
		throw new Error(`Dimension mismatch: ${imgA.width}x${imgA.height} vs ${imgB.width}x${imgB.height}`);
	}
	const w = imgA.width;
	const h = imgA.height;
	const a = imgA.data;
	const b = imgB.data;
	const n = w * h;

	let absSum = 0;
	const lumaA = new Float32Array(n);
	const lumaB = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		const o = i * 4;
		const ra = a[o], ga = a[o + 1], ba = a[o + 2];
		const rb = b[o], gb = b[o + 1], bb = b[o + 2];
		absSum += Math.abs(ra - rb) + Math.abs(ga - gb) + Math.abs(ba - bb);
		lumaA[i] = 0.299 * ra + 0.587 * ga + 0.114 * ba;
		lumaB[i] = 0.299 * rb + 0.587 * gb + 0.114 * bb;
	}
	const mae = absSum / (n * 3);

	// Standard 8x8 non-overlapping block SSIM (C1=(0.01*255)^2, C2=(0.03*255)^2).
	const c1 = 6.5025;
	const c2 = 58.5225;
	const bw = Math.floor(w / 8);
	const bh = Math.floor(h / 8);
	let ssimSum = 0;
	let blocks = 0;

	for (let by = 0; by < bh; by++) {
		for (let bx = 0; bx < bw; bx++) {
			let sumA = 0, sumB = 0;
			for (let dy = 0; dy < 8; dy++) {
				const row = (by * 8 + dy) * w + bx * 8;
				for (let dx = 0; dx < 8; dx++) {
					sumA += lumaA[row + dx];
					sumB += lumaB[row + dx];
				}
			}
			const meanA = sumA / 64;
			const meanB = sumB / 64;
			let varA = 0, varB = 0, cov = 0;
			for (let dy = 0; dy < 8; dy++) {
				const row = (by * 8 + dy) * w + bx * 8;
				for (let dx = 0; dx < 8; dx++) {
					const da = lumaA[row + dx] - meanA;
					const db = lumaB[row + dx] - meanB;
					varA += da * da;
					varB += db * db;
					cov += da * db;
				}
			}
			varA /= 63;
			varB /= 63;
			cov /= 63;
			const num = (2 * meanA * meanB + c1) * (2 * cov + c2);
			const den = (meanA * meanA + meanB * meanB + c1) * (varA + varB + c2);
			ssimSum += num / den;
			blocks++;
		}
	}
	return { ssim: blocks > 0 ? ssimSum / blocks : 0, mae };
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcInput = Buffer.concat([typeBuf, data]);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(crcInput), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		const rowOffset = y * (stride + 1);
		raw[rowOffset] = 0;
		const srcStart = y * stride;
		raw.set(rgba.subarray(srcStart, srcStart + stride), rowOffset + 1);
	}

	const compressed = deflateSync(raw, { level: 6 });
	return Buffer.concat([
		sig,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', compressed),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function parseHexColor(hex) {
	const clean = String(hex || '#3b82f6').replace(/^#/, '');
	const num = Number.parseInt(clean.slice(0, 6), 16);
	if (!Number.isFinite(num)) return [59, 130, 246, 255];
	return [(num >> 16) & 0xff, (num >> 8) & 0xff, num & 0xff, 255];
}

function fillRect(canvas, cw, ch, x, y, w, h, rgba) {
	const x0 = Math.max(0, Math.floor(x));
	const y0 = Math.max(0, Math.floor(y));
	const x1 = Math.min(cw, Math.floor(x + w));
	const y1 = Math.min(ch, Math.floor(y + h));
	const [r, g, b, a] = rgba;
	for (let py = y0; py < y1; py++) {
		let idx = (py * cw + x0) * 4;
		for (let px = x0; px < x1; px++) {
			canvas[idx] = r;
			canvas[idx + 1] = g;
			canvas[idx + 2] = b;
			canvas[idx + 3] = a;
			idx += 4;
		}
	}
}

function strokeRect(canvas, cw, ch, x, y, w, h, rgba) {
	fillRect(canvas, cw, ch, x, y, w, 1, rgba);
	fillRect(canvas, cw, ch, x, y + h - 1, w, 1, rgba);
	fillRect(canvas, cw, ch, x, y, 1, h, rgba);
	fillRect(canvas, cw, ch, x + w - 1, y, 1, h, rgba);
}

function blitImage(canvas, cw, ch, img, dstX, dstY) {
	const src = img.data;
	for (let y = 0; y < img.height; y++) {
		const ty = dstY + y;
		if (ty < 0 || ty >= ch) continue;
		for (let x = 0; x < img.width; x++) {
			const tx = dstX + x;
			if (tx < 0 || tx >= cw) continue;
			const sIdx = (y * img.width + x) * 4;
			const dIdx = (ty * cw + tx) * 4;
			canvas[dIdx] = src[sIdx];
			canvas[dIdx + 1] = src[sIdx + 1];
			canvas[dIdx + 2] = src[sIdx + 2];
			canvas[dIdx + 3] = 255;
		}
	}
}

function drawText(canvas, cw, ch, text, x, y, rgba, scale = 1) {
	const str = String(text);
	const [r, g, b, a] = rgba;
	let cursorX = Math.floor(x);
	const baseY = Math.floor(y);
	for (let i = 0; i < str.length; i++) {
		const chKey = str[i];
		const glyph = FONT_5X7[chKey] || FONT_5X7[chKey.toUpperCase()] || FONT_5X7[' '];
		for (let row = 0; row < 7; row++) {
			const bits = glyph[row];
			for (let col = 0; col < 5; col++) {
				if ((bits & (1 << (4 - col))) !== 0) {
					for (let sy = 0; sy < scale; sy++) {
						const py = baseY + row * scale + sy;
						if (py < 0 || py >= ch) continue;
						for (let sx = 0; sx < scale; sx++) {
							const px = cursorX + col * scale + sx;
							if (px < 0 || px >= cw) continue;
							const idx = (py * cw + px) * 4;
							canvas[idx] = r;
							canvas[idx + 1] = g;
							canvas[idx + 2] = b;
							canvas[idx + 3] = a;
						}
					}
				}
			}
		}
		cursorX += 6 * scale;
	}
	return cursorX;
}

function measureTextWidth(text, scale = 1) {
	return Math.max(0, String(text).length * 6 * scale - scale);
}

function renderHtmlWithVibeHtml(vibeHtmlBin, htmlPath, outPng) {
	const res = spawnSync(
		vibeHtmlBin,
		[
			path.basename(htmlPath),
			outPng,
			'--size',
			`${DESKTOP_W}x${DESKTOP_H}`,
			'--frames',
			'2',
			'--hide-scrollbars',
		],
		{
			cwd: path.dirname(htmlPath),
			encoding: 'utf8',
			timeout: 30000,
		},
	);
	if (res.status !== 0 || !fs.existsSync(outPng)) {
		throw new Error(
			`vibe-html-render failed for ${htmlPath} (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`,
		);
	}
	return { png: fs.readFileSync(outPng), log: (res.stdout || '').trim() };
}

function captureNativeEditionPng(vibeboxBin, preset, outPng) {
	const res = spawnSync(
		vibeboxBin,
		['run', '--engine=native', preset, '--frames', '2', '--png', outPng],
		{
			cwd: REPO_ROOT,
			encoding: 'utf8',
			timeout: 30000,
		},
	);
	if (res.status !== 0 || !fs.existsSync(outPng)) {
		throw new Error(
			`vibebox native capture failed for "${preset}" (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`,
		);
	}
	return fs.readFileSync(outPng);
}

function main() {
	if (!fs.existsSync(INDEX_PATH)) {
		console.error(`Missing ${INDEX_PATH}`);
		process.exit(1);
	}

	const index = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
	const editionMap = new Map((index.editions || []).map((e) => [e.edition, e]));
	const vibeboxBin = resolveVibeboxBin();
	const vibeHtmlBin = resolveVibeHtmlRenderBin();

	fs.mkdirSync(HTML_OUT_DIR, { recursive: true });
	const assetsLink = path.join(HTML_OUT_DIR, 'windows-real');
	const assetsTarget = path.join(REPO_ROOT, 'public', 'icons', 'windows-real');
	try {
		fs.lstatSync(assetsLink);
	} catch {
		fs.symlinkSync(assetsTarget, assetsLink);
	}
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibe-html-collage-'));

	const canvas = new Uint8Array(CANVAS_W * CANVAS_H * 4);
	fillRect(canvas, CANVAS_W, CANVAS_H, 0, 0, CANVAS_W, CANVAS_H, [11, 14, 20, 255]);
	fillRect(canvas, CANVAS_W, CANVAS_H, 0, 0, CANVAS_W, HEADER_H, [18, 24, 36, 255]);
	fillRect(canvas, CANVAS_W, CANVAS_H, 0, HEADER_H - 1, CANVAS_W, 1, [45, 58, 82, 255]);

	drawText(
		canvas,
		CANVAS_W,
		CANVAS_H,
		'vibe-html All-Editions Windows Collage (3x3)',
		PAD,
		12,
		[240, 246, 255, 255],
		2,
	);
	const rightSubtitle = `9 HTML/CSS Redraws | native/vibe-html | ${CANVAS_W}x${CANVAS_H}`;
	drawText(
		canvas,
		CANVAS_W,
		CANVAS_H,
		rightSubtitle,
		CANVAS_W - PAD - measureTextWidth(rightSubtitle, 1),
		16,
		[156, 178, 206, 255],
		1,
	);

	const results = [];
	try {
		for (let i = 0; i < COLLAGE_EDITIONS.length; i++) {
			const edId = COLLAGE_EDITIONS[i];
			const entry = editionMap.get(edId);
			if (!entry) throw new Error(`Edition "${edId}" not found in ${INDEX_PATH}`);
			const preset = PRESET_MAP[edId];

			const htmlPath = path.join(HTML_OUT_DIR, `${edId}.html`);
			fs.writeFileSync(htmlPath, buildEditionHtml(edId), 'utf8');

			const htmlPngPath = path.join(tmpDir, `${edId}-html.png`);
			const nativePngPath = path.join(tmpDir, `${edId}-native.png`);

			const { png: htmlPngBuf } = renderHtmlWithVibeHtml(vibeHtmlBin, htmlPath, htmlPngPath);
			const nativePngBuf = captureNativeEditionPng(vibeboxBin, preset, nativePngPath);

			const htmlImg = decodePng(htmlPngBuf);
			const nativeImg = decodePng(nativePngBuf);
			const { ssim, mae } = computeSsimAndMae(htmlImg, nativeImg);
			const scaled = resizeBilinear(htmlImg, CELL_IMG_W, CELL_IMG_H);

			const col = i % COLS;
			const row = Math.floor(i / COLS);
			const cellX = PAD + col * (CELL_W + GAP);
			const cellY = HEADER_H + PAD + row * (CELL_H + GAP);

			fillRect(canvas, CANVAS_W, CANVAS_H, cellX, cellY, CELL_W, BANNER_H, [20, 26, 38, 255]);
			const accentHex = entry.wallpaperPreview?.previewPalette?.[0] || '#3b82f6';
			fillRect(canvas, CANVAS_W, CANVAS_H, cellX, cellY, 4, BANNER_H, parseHexColor(accentHex));

			const leftTitle = `${entry.name} (Build ${entry.build})`;
			const rightMeta = `SSIM ${ssim.toFixed(4)} | MAE ${mae.toFixed(2)}`;
			drawText(canvas, CANVAS_W, CANVAS_H, leftTitle, cellX + 10, cellY + 4, [242, 246, 252, 255], 1);

			const metricColor = ssim >= 0.85 ? [110, 231, 183, 255] : [251, 191, 36, 255];
			drawText(
				canvas,
				CANVAS_W,
				CANVAS_H,
				rightMeta,
				cellX + CELL_W - 8 - measureTextWidth(rightMeta, 1),
				cellY + 4,
				metricColor,
				1,
			);

			const wpName = entry.wallpaperPreview?.name || entry.themeName;
			const subLine = `HTML: ${edId}.html | Theme: ${entry.themeName} | WP: ${wpName}`;
			drawText(canvas, CANVAS_W, CANVAS_H, subLine, cellX + 10, cellY + 15, [154, 174, 198, 255], 1);

			blitImage(canvas, CANVAS_W, CANVAS_H, scaled, cellX, cellY + BANNER_H);
			strokeRect(canvas, CANVAS_W, CANVAS_H, cellX, cellY, CELL_W, CELL_H, [48, 60, 82, 255]);

			results.push({ edition: edId, name: entry.name, build: entry.build, preset, ssim, mae });
		}

		const pngBuf = encodePng(CANVAS_W, CANVAS_H, canvas);
		for (const outPath of DEFAULT_OUTPUTS) {
			fs.mkdirSync(path.dirname(outPath), { recursive: true });
			fs.writeFileSync(outPath, pngBuf);
		}

		console.log(`Rendered vibe-html 3x3 Windows collage: ${CANVAS_W}x${CANVAS_H} (${pngBuf.length} bytes)`);
		for (const outPath of DEFAULT_OUTPUTS) {
			console.log(`  output: ${outPath}`);
		}
		console.log('');
		console.log('Edition  Name                  Preset   SSIM    MAE (0-255)');
		console.log('-----------------------------------------------------------');
		let ssimSum = 0;
		let maeSum = 0;
		for (const r of results) {
			ssimSum += r.ssim;
			maeSum += r.mae;
			console.log(
				`${r.edition.padEnd(8)} ${r.name.padEnd(21)} ${r.preset.padEnd(8)} ${r.ssim.toFixed(4)}  ${r.mae.toFixed(2)}`,
			);
		}
		console.log('-----------------------------------------------------------');
		console.log(
			`AVERAGE                                 ${(ssimSum / results.length).toFixed(4)}  ${(maeSum / results.length).toFixed(2)}`,
		);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

main();
