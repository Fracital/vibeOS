#!/usr/bin/env node
// Pack open-source Windows GTK3 and XFWM4 themes (Chicago95, Windows-7,
// Windows-8.1, Windows-10, Fluent, Fluent-Dark) into:
//   - themes/xfwm4-themes.pack.gz
//   - tooling/data/rootfs-extra-themes.pack.gz
//
// Usage: node tooling/pack-windows-themes.mjs [--src /tmp/win-themes]

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import { deflateSync, gunzipSync, gzipSync } from 'node:zlib';

const root = resolve(import.meta.dirname, '..');
const srcArgIdx = process.argv.indexOf('--src');
const srcRoot = resolve(srcArgIdx >= 0 && process.argv[srcArgIdx + 1] ? process.argv[srcArgIdx + 1] : '/tmp/win-themes');

const xfwmPackPath = join(root, 'themes/xfwm4-themes.pack.gz');
const rootfsPackPath = join(root, 'tooling/data/rootfs-extra-themes.pack.gz');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Standard CRC32 table for PNG chunks.
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
	crcTable[i] = c >>> 0;
}
function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}
function encodeRgbaPng(width, height, rgba) {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0; // filter None
		rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
	}
	const idat = deflateSync(raw, { level: 9 });
	return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}
function readPngSize(buf) {
	if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIG)) {
		throw new Error('Invalid PNG header');
	}
	return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

const NAMED_COLORS = {
	none: [0, 0, 0, 0],
	black: [0, 0, 0, 255],
	white: [255, 255, 255, 255],
	red: [255, 0, 0, 255],
	green: [0, 128, 0, 255],
	blue: [0, 0, 255, 255],
	gray: [128, 128, 128, 255],
	grey: [128, 128, 128, 255],
	silver: [192, 192, 192, 255],
	navy: [0, 0, 128, 255],
	yellow: [255, 255, 0, 255],
	cyan: [0, 255, 255, 255],
	magenta: [255, 0, 255, 255],
};

function parseColor(spec) {
	const s = spec.trim().toLowerCase();
	if (s in NAMED_COLORS) return NAMED_COLORS[s];
	if (s.startsWith('#')) {
		const hex = s.slice(1);
		if (hex.length === 3) {
			return [
				parseInt(hex[0] + hex[0], 16),
				parseInt(hex[1] + hex[1], 16),
				parseInt(hex[2] + hex[2], 16),
				255,
			];
		}
		if (hex.length === 6) {
			return [
				parseInt(hex.slice(0, 2), 16),
				parseInt(hex.slice(2, 4), 16),
				parseInt(hex.slice(4, 6), 16),
				255,
			];
		}
		if (hex.length === 12) {
			return [
				parseInt(hex.slice(0, 2), 16),
				parseInt(hex.slice(4, 6), 16),
				parseInt(hex.slice(8, 10), 16),
				255,
			];
		}
	}
	throw new Error(`Unsupported XPM color: ${spec}`);
}

function parseThemerc(text) {
	const map = new Map();
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		const eq = line.indexOf('=');
		if (eq < 1) continue;
		map.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1).trim());
	}
	return map;
}

// Parse XPM3 and resolve xfwm4 symbolic colors ("s active_color_1", etc.) from themerc.
function xpmToPng(xpmText, rcMap) {
	const strings = [];
	const re = /"((?:[^"\\]|\\.)*)"/g;
	let m;
	while ((m = re.exec(xpmText)) !== null) {
		strings.push(m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
	}
	if (strings.length < 2) throw new Error('Invalid XPM: no string entries');
	const [width, height, numColors, cpp] = strings[0].trim().split(/\s+/).map(Number);
	if (!width || !height || !numColors || !cpp) {
		throw new Error(`Invalid XPM header: ${strings[0]}`);
	}
	const palette = new Map();
	for (let i = 0; i < numColors; i++) {
		const line = strings[1 + i];
		const key = line.slice(0, cpp);
		const rest = line.slice(cpp).trim();
		const tokens = rest.split(/\s+/);
		let cVal = null;
		let sVal = null;
		for (let t = 0; t < tokens.length - 1; t += 2) {
			const k = tokens[t];
			const v = tokens[t + 1];
			if (k === 'c') cVal = v;
			else if (k === 's') sVal = v.toLowerCase();
		}
		// xfwm4 replaces symbolic colors with themerc overrides when present.
		let resolved = cVal ?? 'None';
		if (sVal && rcMap.has(sVal)) {
			const rcColor = rcMap.get(sVal);
			if (/^#[0-9a-f]{3,12}$/i.test(rcColor)) resolved = rcColor;
		}
		palette.set(key, parseColor(resolved));
	}
	const rgba = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++) {
		const row = strings[1 + numColors + y];
		if (row === undefined) throw new Error(`XPM truncated at row ${y}`);
		for (let x = 0; x < width; x++) {
			const pxKey = row.slice(x * cpp, (x + 1) * cpp);
			const color = palette.get(pxKey) ?? [0, 0, 0, 0];
			const idx = (y * width + x) * 4;
			rgba[idx] = color[0];
			rgba[idx + 1] = color[1];
			rgba[idx + 2] = color[2];
			rgba[idx + 3] = color[3];
		}
	}
	return { png: encodeRgbaPng(width, height, rgba), width, height };
}

function makeSolidPng(width, height, hex, topBorderHex = null, bottomBorderHex = null, leftBorderHex = null, rightBorderHex = null) {
	const bg = parseColor(hex);
	const top = topBorderHex ? parseColor(topBorderHex) : null;
	const bottom = bottomBorderHex ? parseColor(bottomBorderHex) : null;
	const left = leftBorderHex ? parseColor(leftBorderHex) : null;
	const right = rightBorderHex ? parseColor(rightBorderHex) : null;
	const rgba = Buffer.alloc(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			let c = bg;
			if (top && y === 0) c = top;
			else if (bottom && y === height - 1) c = bottom;
			else if (left && x === 0) c = left;
			else if (right && x === width - 1) c = right;
			const idx = (y * width + x) * 4;
			rgba[idx] = c[0];
			rgba[idx + 1] = c[1];
			rgba[idx + 2] = c[2];
			rgba[idx + 3] = c[3];
		}
	}
	return { png: encodeRgbaPng(width, height, rgba), width, height };
}

// Load an xfwm4 directory (PNG takes precedence over XPM, matching xfwm4).
function loadXfwmDir(dirPath, themercPath = null) {
	const rcText = readFileSync(themercPath ?? join(dirPath, 'themerc'), 'utf8');
	const rcMap = parseThemerc(rcText);
	const entries = readdirSync(dirPath);
	const byPart = new Map();
	for (const name of entries) {
		const ext = extname(name).toLowerCase();
		if (ext !== '.png' && ext !== '.xpm') continue;
		const part = basename(name, ext);
		if (!/^[a-z0-9-]+$/.test(part)) continue;
		const prev = byPart.get(part);
		if (!prev || ext === '.png') {
			byPart.set(part, { file: join(dirPath, name), ext });
		}
	}
	const images = new Map();
	for (const [part, { file, ext }] of [...byPart.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
		if (ext === '.png') {
			const png = readFileSync(file);
			const { width, height } = readPngSize(png);
			images.set(part, { png, width, height });
		} else {
			const { png, width, height } = xpmToPng(readFileSync(file, 'utf8'), rcMap);
			images.set(part, { png, width, height });
		}
	}
	if (!images.has('title-3-active')) {
		throw new Error(`Missing title-3-active in ${dirPath}`);
	}
	return { rc: rcText, images };
}

// Synthesize Windows-8.1 xfwm4 theme using its upstream unity/ button PNGs and
// metacity-theme-3.xml color constants (B00merang-Project/Windows-8.1 has no xfwm4/ dir).
function buildWindows81Xfwm(win81Dir) {
	const rc = [
		'# Name: Windows 8.1 xfwm4 Theme',
		'# Derived from B00merang-Project/Windows-8.1 metacity-1 and unity assets',
		'# License: GPL-3.0',
		'',
		'active_text_color=#000000',
		'inactive_text_color=#8c8c8c',
		'button_layout=O|HMC',
		'button_offset=4',
		'button_spacing=1',
		'full_width_title=true',
		'maximized_offset=0',
		'show_app_icon=true',
		'title_alignment=center',
		'title_horizontal_offset=2',
		'title_vertical_offset_active=0',
		'title_vertical_offset_inactive=0',
		'title_shadow_active=false',
		'title_shadow_inactive=false',
		'shadow_delta_height=0',
		'shadow_delta_width=0',
		'shadow_delta_x=0',
		'shadow_delta_y=0',
		'shadow_opacity=30',
		'',
	].join('\n');

	const activeBg = '#6badf6';
	const inactiveBg = '#ebebeb';
	const activeBorder = '#5284bc';
	const inactiveBorder = '#d3d3d3';
	const titleH = 28;
	const borderW = 5;

	const images = new Map();
	for (let i = 1; i <= 5; i++) {
		images.set(`title-${i}-active`, makeSolidPng(8, titleH, activeBg, activeBorder));
		images.set(`title-${i}-inactive`, makeSolidPng(8, titleH, inactiveBg, inactiveBorder));
	}
	images.set('top-left-active', makeSolidPng(borderW, titleH, activeBg, activeBorder, null, activeBorder));
	images.set('top-left-inactive', makeSolidPng(borderW, titleH, inactiveBg, inactiveBorder, null, inactiveBorder));
	images.set('top-right-active', makeSolidPng(borderW, titleH, activeBg, activeBorder, null, null, activeBorder));
	images.set('top-right-inactive', makeSolidPng(borderW, titleH, inactiveBg, inactiveBorder, null, null, inactiveBorder));
	images.set('left-active', makeSolidPng(borderW, 16, activeBg, null, null, activeBorder));
	images.set('left-inactive', makeSolidPng(borderW, 16, inactiveBg, null, null, inactiveBorder));
	images.set('right-active', makeSolidPng(borderW, 16, activeBg, null, null, null, activeBorder));
	images.set('right-inactive', makeSolidPng(borderW, 16, inactiveBg, null, null, null, inactiveBorder));
	images.set('bottom-active', makeSolidPng(16, borderW, activeBg, null, activeBorder));
	images.set('bottom-inactive', makeSolidPng(16, borderW, inactiveBg, null, inactiveBorder));
	images.set('bottom-left-active', makeSolidPng(borderW, borderW, activeBg, null, activeBorder, activeBorder));
	images.set('bottom-left-inactive', makeSolidPng(borderW, borderW, inactiveBg, null, inactiveBorder, inactiveBorder));
	images.set('bottom-right-active', makeSolidPng(borderW, borderW, activeBg, null, activeBorder, null, activeBorder));
	images.set('bottom-right-inactive', makeSolidPng(borderW, borderW, inactiveBg, null, inactiveBorder, null, inactiveBorder));

	// Composite the 20px-tall unity button PNGs onto a 28px-tall titlebar slice (1px top border + 20px button + 7px titlebar fill).
	const unityDir = join(win81Dir, 'unity');
	const padButton = (file, bgHex, borderHex) => {
		const srcPng = join(unityDir, file);
		const out = execFileSync('magick', [
			srcPng,
			'-background', bgHex,
			'-gravity', 'north',
			'-splice', `0x1`,
			'-fill', borderHex,
			'-draw', 'rectangle 0,0 100,0',
			'-gravity', 'south',
			'-splice', `0x7`,
			'png:-',
		]);
		const { width, height } = readPngSize(out);
		return { png: out, width, height };
	};

	const buttonMap = [
		['close-active', 'close.png', activeBg, activeBorder],
		['close-inactive', 'close_unfocused.png', inactiveBg, inactiveBorder],
		['close-prelight', 'close_focused_prelight.png', activeBg, activeBorder],
		['close-pressed', 'close_focused_pressed.png', activeBg, activeBorder],
		['hide-active', 'minimize.png', activeBg, activeBorder],
		['hide-inactive', 'minimize.png', inactiveBg, inactiveBorder],
		['hide-prelight', 'minimize_focused_prelight.png', activeBg, activeBorder],
		['hide-pressed', 'minimize_focused_pressed.png', activeBg, activeBorder],
		['maximize-active', 'maximize.png', activeBg, activeBorder],
		['maximize-inactive', 'maximize.png', inactiveBg, inactiveBorder],
		['maximize-prelight', 'maximize_focused_prelight.png', activeBg, activeBorder],
		['maximize-pressed', 'maximize_focused_pressed.png', activeBg, activeBorder],
		['maximize-toggled-active', 'unmaximize.png', activeBg, activeBorder],
		['maximize-toggled-inactive', 'unmaximize.png', inactiveBg, inactiveBorder],
		['maximize-toggled-prelight', 'unmaximize_focused_prelight.png', activeBg, activeBorder],
		['maximize-toggled-pressed', 'unmaximize_focused_pressed.png', activeBg, activeBorder],
	];
	for (const [part, file, bg, border] of buttonMap) {
		images.set(part, padButton(file, bg, border));
	}
	return { rc, images };
}

function collectFilesRecursive(dirPath, vfsPrefix, filterFn) {
	const results = [];
	const walk = (cur) => {
		for (const ent of readdirSync(cur, { withFileTypes: true })) {
			const full = join(cur, ent.name);
			if (ent.isDirectory()) {
				walk(full);
			} else if (ent.isFile()) {
				const rel = relative(dirPath, full).split('\\').join('/');
				if (!filterFn || filterFn(rel, ent.name)) {
					results.push([`${vfsPrefix}/${rel}`, readFileSync(full)]);
				}
			}
		}
	};
	walk(dirPath);
	return results;
}

const isGtk3AssetFile = (rel, name) => {
	if (name.startsWith('.')) return false;
	const ext = extname(name).toLowerCase();
	return ['.css', '.ini', '.png', '.svg', '.jpg', '.jpeg', '.gif'].includes(ext);
};

function makeIndexTheme(name, comment) {
	return Buffer.from(
		[
			'[Desktop Entry]',
			'Type=X-GNOME-Metatheme',
			`Name=${name}`,
			`Comment=${comment}`,
			'Encoding=UTF-8',
			'',
			'[X-GNOME-Metatheme]',
			`GtkTheme=${name}`,
			`MetacityTheme=${name}`,
			'',
		].join('\n'),
		'utf8'
	);
}

// Build the 6 Windows theme payloads.
const themesToAdd = [];

// 1. Chicago95 (Windows 95)
{
	const base = join(srcRoot, 'Chicago95/Theme/Chicago95');
	const xfwm = loadXfwmDir(join(base, 'xfwm4'));
	const files = [
		['/usr/share/themes/Chicago95/index.theme', makeIndexTheme('Chicago95', 'Windows 95 GTK 3 and Xfwm4 theme (grassmunk/Chicago95)')],
		['/usr/share/themes/Chicago95/xfwm4/themerc', Buffer.from(xfwm.rc, 'utf8')],
		...collectFilesRecursive(join(base, 'gtk-3.0'), '/usr/share/themes/Chicago95/gtk-3.0', isGtk3AssetFile),
	];
	themesToAdd.push({ name: 'Chicago95', xfwm, files });
}

// 2. Windows-7 (Windows 7 Aero)
{
	const base = join(srcRoot, 'Windows-7');
	const xfwm = loadXfwmDir(join(base, 'xfwm4'));
	const files = [
		['/usr/share/themes/Windows-7/index.theme', makeIndexTheme('Windows-7', 'Windows 7 Aero GTK 3 and Xfwm4 theme (B00merang-Project/Windows-7)')],
		['/usr/share/themes/Windows-7/COPYING', readFileSync(join(base, 'LICENSE'))],
		['/usr/share/themes/Windows-7/xfwm4/themerc', Buffer.from(xfwm.rc, 'utf8')],
		...collectFilesRecursive(join(base, 'gtk-3.0'), '/usr/share/themes/Windows-7/gtk-3.0', isGtk3AssetFile),
	];
	themesToAdd.push({ name: 'Windows-7', xfwm, files });
}

// 3. Windows-8.1 (Windows 8.1)
{
	const base = join(srcRoot, 'Windows-8.1');
	const xfwm = buildWindows81Xfwm(base);
	// Place gtk-3.20 (modern GTK 3.20+ CSS) in gtk-3.0/ so Xfce Appearance discovers gtk-3.0/gtk.css.
	const files = [
		['/usr/share/themes/Windows-8.1/index.theme', makeIndexTheme('Windows-8.1', 'Windows 8.1 GTK 3 and Xfwm4 theme (B00merang-Project/Windows-8.1)')],
		['/usr/share/themes/Windows-8.1/COPYING', readFileSync(join(base, 'LICENSE'))],
		['/usr/share/themes/Windows-8.1/xfwm4/themerc', Buffer.from(xfwm.rc, 'utf8')],
		...collectFilesRecursive(join(base, 'gtk-3.20'), '/usr/share/themes/Windows-8.1/gtk-3.0', isGtk3AssetFile),
	];
	themesToAdd.push({ name: 'Windows-8.1', xfwm, files });
}

// 4. Windows-10 (Windows 10)
{
	const base = join(srcRoot, 'Windows-10');
	const xfwm = loadXfwmDir(join(base, 'xfwm4'));
	// Place gtk-3.20 (modern GTK 3.20+ CSS) in gtk-3.0/ so Xfce Appearance discovers gtk-3.0/gtk.css.
	const files = [
		['/usr/share/themes/Windows-10/index.theme', makeIndexTheme('Windows-10', 'Windows 10 GTK 3 and Xfwm4 theme (B00merang-Project/Windows-10)')],
		['/usr/share/themes/Windows-10/COPYING', readFileSync(join(base, 'LICENSE.md'))],
		['/usr/share/themes/Windows-10/xfwm4/themerc', Buffer.from(xfwm.rc, 'utf8')],
		...collectFilesRecursive(join(base, 'gtk-3.20'), '/usr/share/themes/Windows-10/gtk-3.0', isGtk3AssetFile),
	];
	themesToAdd.push({ name: 'Windows-10', xfwm, files });
}

// 5 & 6. Fluent and Fluent-Dark (Windows 11 Fluent Design)
{
	const base = join(srcRoot, 'Fluent-gtk-theme');
	const copyLicense = readFileSync(join(base, 'COPYING'));
	const gtkAssets = collectFilesRecursive(join(base, 'src/gtk/assets'), '/usr/share/themes/__NAME__/gtk-3.0/assets', isGtk3AssetFile);
	const gtkScalable = collectFilesRecursive(join(base, 'src/gtk/scalable'), '/usr/share/themes/__NAME__/gtk-3.0/assets/scalable', isGtk3AssetFile);

	for (const variant of [
		{
			name: 'Fluent',
			comment: 'Windows 11 Fluent Light GTK 3 and Xfwm4 theme (vinceliuice/Fluent-gtk-theme)',
			cssFile: 'src/gtk/3.0/gtk-Light.css',
			thumbFile: 'src/gtk/thumbnail.png',
			xfwmDir: 'src/xfwm4/assets-Light',
			themerc: 'src/xfwm4/themerc-Light',
		},
		{
			name: 'Fluent-Dark',
			comment: 'Windows 11 Fluent Dark GTK 3 and Xfwm4 theme (vinceliuice/Fluent-gtk-theme)',
			cssFile: 'src/gtk/3.0/gtk-Dark.css',
			thumbFile: 'src/gtk/thumbnail-Dark.png',
			xfwmDir: 'src/xfwm4/assets-Dark',
			themerc: 'src/xfwm4/themerc',
		},
	]) {
		const xfwm = loadXfwmDir(join(base, variant.xfwmDir), join(base, variant.themerc));
		const files = [
			[`/usr/share/themes/${variant.name}/index.theme`, makeIndexTheme(variant.name, variant.comment)],
			[`/usr/share/themes/${variant.name}/COPYING`, copyLicense],
			[`/usr/share/themes/${variant.name}/xfwm4/themerc`, Buffer.from(xfwm.rc, 'utf8')],
			[`/usr/share/themes/${variant.name}/gtk-3.0/gtk.css`, readFileSync(join(base, variant.cssFile))],
			[`/usr/share/themes/${variant.name}/gtk-3.0/thumbnail.png`, readFileSync(join(base, variant.thumbFile))],
			...gtkAssets.map(([p, b]) => [p.replace('__NAME__', variant.name), b]),
			...gtkScalable.map(([p, b]) => [p.replace('__NAME__', variant.name), b]),
		];
		themesToAdd.push({ name: variant.name, xfwm, files });
	}
}

// Merge into themes/xfwm4-themes.pack.gz
function updateXfwmPack() {
	const beforeBytes = statSync(xfwmPackPath).size;
	const raw = gunzipSync(readFileSync(xfwmPackPath));
	const hLen = raw.readUInt32LE(0);
	const oldHeader = JSON.parse(raw.subarray(4, 4 + hLen).toString('utf8'));
	const oldPayload = raw.subarray(4 + hLen);

	const newThemes = new Map();
	// Preserve all existing themes first.
	for (const [name, entry] of Object.entries(oldHeader.themes)) {
		const imgs = new Map();
		for (const [part, [off, len, w, h]] of Object.entries(entry.images)) {
			imgs.set(part, { png: Buffer.from(oldPayload.subarray(off, off + len)), width: w, height: h });
		}
		newThemes.set(name, { rc: entry.rc, images: imgs });
	}
	// Add/replace Windows themes.
	for (const t of themesToAdd) {
		newThemes.set(t.name, t.xfwm);
	}

	const dedup = new Map();
	const chunks = [];
	let offset = 0;
	const outThemes = {};
	for (const name of [...newThemes.keys()].sort()) {
		const { rc, images } = newThemes.get(name);
		const outImages = {};
		for (const part of [...images.keys()].sort()) {
			const { png, width, height } = images.get(part);
			const hash = createHash('sha256').update(png).digest('hex');
			let loc = dedup.get(hash);
			if (!loc) {
				loc = [offset, png.length];
				dedup.set(hash, loc);
				chunks.push(png);
				offset += png.length;
			}
			outImages[part] = [loc[0], loc[1], width, height];
		}
		outThemes[name] = { rc, images: outImages };
	}

	const headerBuf = Buffer.from(JSON.stringify({ themes: outThemes }), 'utf8');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32LE(headerBuf.length, 0);
	const combined = Buffer.concat([lenBuf, headerBuf, ...chunks]);
	const gz = gzipSync(combined, { level: 9 });
	writeFileSync(xfwmPackPath, gz);
	console.log(
		`themes/xfwm4-themes.pack.gz: ${Object.keys(oldHeader.themes).length} -> ${Object.keys(outThemes).length} themes, ` +
		`${beforeBytes} -> ${gz.length} bytes (+${gz.length - beforeBytes} bytes)`
	);
}

// Merge into tooling/data/rootfs-extra-themes.pack.gz
function updateRootfsPack() {
	const beforeBytes = statSync(rootfsPackPath).size;
	const raw = gunzipSync(readFileSync(rootfsPackPath));
	const hLen = raw.readUInt32LE(0);
	const oldHeader = JSON.parse(raw.subarray(4, 4 + hLen).toString('utf8'));
	const oldPayload = raw.subarray(4 + hLen);

	const addedNames = new Set(themesToAdd.map((t) => t.name));
	const fileMap = new Map();
	for (const [vfsPath, off, len] of oldHeader.files) {
		const m = vfsPath.match(/^\/usr\/share\/themes\/([^/]+)\//);
		if (m && addedNames.has(m[1])) continue;
		fileMap.set(vfsPath, Buffer.from(oldPayload.subarray(off, off + len)));
	}
	for (const t of themesToAdd) {
		for (const [vfsPath, buf] of t.files) {
			fileMap.set(vfsPath, buf);
		}
	}

	const dedup = new Map();
	const chunks = [];
	let offset = 0;
	const outFiles = [];
	for (const vfsPath of [...fileMap.keys()].sort()) {
		const buf = fileMap.get(vfsPath);
		const hash = createHash('sha256').update(buf).digest('hex');
		let loc = dedup.get(hash);
		if (!loc) {
			loc = [offset, buf.length];
			dedup.set(hash, loc);
			chunks.push(buf);
			offset += buf.length;
		}
		outFiles.push([vfsPath, loc[0], loc[1]]);
	}

	const headerBuf = Buffer.from(JSON.stringify({ files: outFiles }), 'utf8');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32LE(headerBuf.length, 0);
	const combined = Buffer.concat([lenBuf, headerBuf, ...chunks]);
	const gz = gzipSync(combined, { level: 9 });
	writeFileSync(rootfsPackPath, gz);
	console.log(
		`tooling/data/rootfs-extra-themes.pack.gz: ${oldHeader.files.length} -> ${outFiles.length} files, ` +
		`${beforeBytes} -> ${gz.length} bytes (+${gz.length - beforeBytes} bytes)`
	);
}

for (const t of themesToAdd) {
	const rawBytes = t.files.reduce((acc, [, b]) => acc + b.length, 0);
	console.log(`Prepared ${t.name}: ${t.xfwm.images.size} xfwm4 parts, ${t.files.length} rootfs files (${(rawBytes / 1024).toFixed(1)} KiB raw)`);
}
updateXfwmPack();
updateRootfsPack();
