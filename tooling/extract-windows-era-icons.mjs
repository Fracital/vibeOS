#!/usr/bin/env node
// Extracts the classic Windows era icons (3.1, 95, 98, ME, NT 4.0, 2000) from the
// real system binaries on the vibeDOS disk images and writes them as lossless PNGs
// under public/icons/windows-real/<set>/, one file per distinct icon resource.
// Pixels are copied from the RT_ICON bitmaps unchanged: palette colors stay exact
// and the AND mask becomes alpha 0. Nothing is scaled or redrawn.
//
// The source tree is the root of a disk image extracted with 7-Zip, for example:
//   scp edge:/srv/static/pages.eli.gift/vibedos/images/win31.img .
//   7z x win31.img -o/tmp/win31-root
// For the large 9x and NT images, extract only the listed modules on edge with
// `7z e <os>.img <path> ...` and copy them back.
//
// Usage:
//   node tooling/extract-windows-era-icons.mjs --set win31 --root /tmp/win31-root
//   node tooling/extract-windows-era-icons.mjs --dump /tmp/win31-root/WINDOWS/PROGMAN.EXE --out /tmp/progman

import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { extractWinBitmap, extractWinIconGroups, pickWinIconImage } = await import(
	join(repoRoot, 'src/nt/x86hle/peIconExtractor.ts')
);

const args = process.argv.slice(2);
const argOf = (flag) => {
	const i = args.indexOf(flag);
	return i >= 0 ? args[i + 1] : undefined;
};

let crcTable = null;
function crc32(buf) {
	if (!crcTable) {
		crcTable = new Uint32Array(256);
		for (let n = 0; n < 256; n++) {
			let c = n;
			for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
			crcTable[n] = c >>> 0;
		}
	}
	let c = 0xffffffff;
	for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
	const out = Buffer.alloc(12 + data.length);
	out.writeUInt32BE(data.length, 0);
	out.write(type, 4, 'latin1');
	data.copy(out, 8);
	out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
	return out;
}

// indexed PNG with a tRNS entry when the icon has at most 256 distinct RGBA values
// (every 1, 4 and 8 bpp icon), otherwise RGBA; both decode to the same pixels
function encodePng(width, height, rgba) {
	const colors = new Map();
	for (let i = 0; i < rgba.length && colors.size <= 256; i += 4) {
		const key = rgba[i + 3] === 0 ? 0 : ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | 0xff) >>> 0;
		if (!colors.has(key)) colors.set(key, colors.size);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
	let raw;
	if (colors.size <= 256) {
		const bits = colors.size <= 2 ? 1 : colors.size <= 4 ? 2 : colors.size <= 16 ? 4 : 8;
		const stride = Math.ceil((width * bits) / 8);
		raw = Buffer.alloc((stride + 1) * height);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const i = (y * width + x) * 4;
				const key = rgba[i + 3] === 0 ? 0 : ((rgba[i] << 24) | (rgba[i + 1] << 16) | (rgba[i + 2] << 8) | 0xff) >>> 0;
				const idx = colors.get(key);
				const bitPos = x * bits;
				raw[y * (stride + 1) + 1 + (bitPos >>> 3)] |= idx << (8 - bits - (bitPos & 7));
			}
		}
		ihdr[8] = bits;
		ihdr[9] = 3;
		const plte = Buffer.alloc(colors.size * 3);
		const trns = Buffer.alloc(colors.size, 255);
		for (const [key, idx] of colors) {
			plte[idx * 3] = key >>> 24;
			plte[idx * 3 + 1] = (key >>> 16) & 0xff;
			plte[idx * 3 + 2] = (key >>> 8) & 0xff;
			if ((key & 0xff) === 0) trns[idx] = 0;
		}
		parts.push(chunk('IHDR', ihdr), chunk('PLTE', plte));
		let lastOpaque = trns.length - 1;
		while (lastOpaque >= 0 && trns[lastOpaque] === 255) lastOpaque--;
		if (lastOpaque >= 0) parts.push(chunk('tRNS', trns.subarray(0, lastOpaque + 1)));
	} else {
		raw = Buffer.alloc((width * 4 + 1) * height);
		for (let y = 0; y < height; y++) {
			Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
		}
		ihdr[8] = 8;
		ihdr[9] = 6;
		parts.push(chunk('IHDR', ihdr));
	}
	parts.push(chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)));
	return Buffer.concat(parts);
}

// case-insensitive lookup, because FAT images keep 8.3 upper case and NTFS keeps mixed case
function findCaseInsensitive(root, relPath) {
	let cur = root;
	for (const part of relPath.split(/[\\/]+/).filter(Boolean)) {
		let names;
		try {
			names = readdirSync(cur);
		} catch {
			return null;
		}
		const hit = names.find((n) => n.toLowerCase() === part.toLowerCase());
		if (!hit) return null;
		cur = join(cur, hit);
	}
	return statSync(cur).isFile() ? cur : null;
}

const moduleCache = new Map();
function loadGroups(path) {
	if (!moduleCache.has(path)) moduleCache.set(path, extractWinIconGroups(new Uint8Array(readFileSync(path))));
	return moduleCache.get(path);
}

function dump(modulePath, outDir) {
	mkdirSync(outDir, { recursive: true });
	const stem = basename(modulePath).replace(/\.[^.]+$/, '').toLowerCase();
	for (const g of loadGroups(modulePath)) {
		for (const img of g.images) {
			const ega = img.colorCount > 0 && img.colorCount < 1 << img.bitCount ? `-${img.colorCount}c` : '';
			const name = `${stem}-${g.index}-${img.width}x${img.height}-${img.bitCount}bpp${ega}.png`;
			writeFileSync(join(outDir, name), encodePng(img.width, img.height, img.rgba));
			console.log(`${name}\tgroup id ${g.id}\ticon id ${img.resourceId}\tinverted ${img.invertedPixels}`);
		}
	}
}

function extractSet(setName, root) {
	const set = ICON_SETS[setName];
	if (!set) throw new Error(`unknown set ${setName}; known: ${Object.keys(ICON_SETS).join(', ')}`);
	const outDir = join(repoRoot, 'public/icons/windows-real', setName);
	mkdirSync(outDir, { recursive: true });
	const sources = {};
	let bytes = 0;
	for (const [name, src] of Object.entries(set.icons)) {
		const path = findCaseInsensitive(root, src.file);
		if (!path) throw new Error(`${setName}/${name}: ${src.file} not found under ${root}`);
		const group = loadGroups(path)[src.index];
		if (!group) throw new Error(`${setName}/${name}: ${src.file} has no icon group ${src.index}`);
		const big = pickWinIconImage(group, set.sizes[0], set.maxBitCount);
		if (!big || big.width !== set.sizes[0]) {
			throw new Error(`${setName}/${name}: no ${set.sizes[0]}px image in ${src.file} group ${src.index}`);
		}
		for (const size of set.sizes) {
			let img = pickWinIconImage(group, size, set.maxBitCount);
			let derived;
			if (!img || img.width !== size) {
				// no native image at this size: DrawIconEx shrinks the large image with
				// StretchBlt in COLORONCOLOR mode, which keeps every n-th pixel
				const step = big.width / size;
				const rgba = new Uint8ClampedArray(size * size * 4);
				for (let y = 0; y < size; y++) {
					for (let x = 0; x < size; x++) {
						const s = (y * step * big.width + x * step) * 4;
						rgba.set(big.rgba.subarray(s, s + 4), (y * size + x) * 4);
					}
				}
				img = { ...big, width: size, height: size, rgba };
				derived = `every ${step}th pixel of the ${big.width}x${big.height} image (no native ${size}x${size})`;
			}
			const file = set.sizes.length > 1 ? `${name}-${size}.png` : `${name}.png`;
			const png = encodePng(img.width, img.height, img.rgba);
			writeFileSync(join(outDir, file), png);
			bytes += png.length;
			sources[file] = {
				module: src.file.replace(/\//g, '\\'),
				groupIndex: src.index,
				groupId: group.id,
				iconId: img.resourceId,
				size: `${img.width}x${img.height}`,
				bitCount: img.bitCount,
				...(img.invertedPixels ? { invertedPixels: img.invertedPixels } : {}),
				...(derived ? { derived } : {}),
			};
		}
	}
	for (const [name, src] of Object.entries(set.bitmaps ?? {})) {
		const path = findCaseInsensitive(root, src.file);
		const bm = path ? extractWinBitmap(new Uint8Array(readFileSync(path)), src.id) : null;
		if (!bm) throw new Error(`${setName}/${name}: no bitmap ${src.id} in ${src.file}`);
		if (src.transparent) {
			const [r, g, b] = src.transparent;
			for (let i = 0; i < bm.rgba.length; i += 4) {
				if (bm.rgba[i] === r && bm.rgba[i + 1] === g && bm.rgba[i + 2] === b) bm.rgba.fill(0, i, i + 4);
			}
		}
		const file = `${name}.png`;
		const png = encodePng(bm.width, bm.height, bm.rgba);
		writeFileSync(join(outDir, file), png);
		bytes += png.length;
		sources[file] = { module: src.file.replace(/\//g, '\\'), bitmapId: src.id, size: `${bm.width}x${bm.height}` };
	}
	writeFileSync(join(outDir, 'sources.json'), JSON.stringify({ image: set.image, sources }, null, '\t') + '\n');
	console.log(`${setName}: ${Object.keys(sources).length} PNGs, ${bytes} bytes -> ${outDir}`);
}

// Icon name -> module (relative to the image root) and group index, the value
// ExtractIcon and Program Manager use. Each set reads only its own disk, except
// SkiFree: ski32.exe 1.04 comes from catalogs/apps/skifree.vapp.br (its only file,
// offset 0), copied to the manifest's installDir under each root before extraction.
// Indexes were checked against the VM framebuffers: win31.vds.br (Program Manager
// groups, and every .GRP item record matches the extracted pixels exactly), and the
// desktops in win95.vds.br, win98.vds.br and states/win2k.vds.br.
const W31 = 'WINDOWS';
const SKI = 'Program Files/SkiFree/ski32.exe';
const win31Icons = {
	computer: { file: `${W31}/SETUP.EXE`, index: 0 },
	network: { file: `${W31}/SYSTEM/MAIN.CPL`, index: 9 },
	folder: { file: `${W31}/PROGMAN.EXE`, index: 33 },
	'file-manager': { file: `${W31}/WINFILE.EXE`, index: 0 },
	'directory-window': { file: `${W31}/WINFILE.EXE`, index: 1 },
	progman: { file: `${W31}/PROGMAN.EXE`, index: 0 },
	'progman-group': { file: `${W31}/PROGMAN.EXE`, index: 7 },
	'dos-app': { file: `${W31}/PROGMAN.EXE`, index: 1 },
	'windows-app': { file: `${W31}/PROGMAN.EXE`, index: 2 },
	'ms-dos': { file: `${W31}/PROGMAN.EXE`, index: 9 },
	'blank-page': { file: `${W31}/PROGMAN.EXE`, index: 26 },
	'exit-door': { file: `${W31}/PROGMAN.EXE`, index: 38 },
	'control-panel': { file: `${W31}/CONTROL.EXE`, index: 0 },
	printer: { file: `${W31}/PRINTMAN.EXE`, index: 0 },
	clipboard: { file: `${W31}/CLIPBRD.EXE`, index: 0 },
	notepad: { file: `${W31}/NOTEPAD.EXE`, index: 0 },
	write: { file: `${W31}/WRITE.EXE`, index: 0 },
	paintbrush: { file: `${W31}/PBRUSH.EXE`, index: 0 },
	calc: { file: `${W31}/CALC.EXE`, index: 0 },
	calendar: { file: `${W31}/CALENDAR.EXE`, index: 0 },
	cardfile: { file: `${W31}/CARDFILE.EXE`, index: 0 },
	clock: { file: `${W31}/CLOCK.EXE`, index: 0 },
	charmap: { file: `${W31}/CHARMAP.EXE`, index: 0 },
	solitaire: { file: `${W31}/SOL.EXE`, index: 0 },
	minesweeper: { file: `${W31}/WINMINE.EXE`, index: 0 },
	skifree: { file: SKI, index: 0 },
	regedit: { file: `${W31}/REGEDIT.EXE`, index: 0 },
	setup: { file: `${W31}/SETUP.EXE`, index: 0 },
	'hard-disk': { file: `${W31}/SETUP.EXE`, index: 3 },
	mplayer: { file: `${W31}/MPLAYER.EXE`, index: 0 },
	sound: { file: `${W31}/SYSTEM/SND.CPL`, index: 0 },
	soundrec: { file: `${W31}/SOUNDREC.EXE`, index: 0 },
	recorder: { file: `${W31}/RECORDER.EXE`, index: 0 },
	terminal: { file: `${W31}/TERMINAL.EXE`, index: 0 },
	packager: { file: `${W31}/PACKAGER.EXE`, index: 0 },
	pifedit: { file: `${W31}/PIFEDIT.EXE`, index: 0 },
	winhelp: { file: `${W31}/WINHELP.EXE`, index: 0 },
	// IDI_ASTERISK of the configured display driver (SYSTEM.INI display.drv=SVGA256.DRV)
	information: { file: `${W31}/SYSTEM/SVGA256.DRV`, index: 3 },
	'windows-logo': { file: `${W31}/SYSTEM/USER.EXE`, index: 0 },
	color: { file: `${W31}/SYSTEM/MAIN.CPL`, index: 0 },
	international: { file: `${W31}/SYSTEM/MAIN.CPL`, index: 1 },
	desktop: { file: `${W31}/SYSTEM/MAIN.CPL`, index: 2 },
	qbasic: { file: `${W31}/MORICONS.DLL`, index: 15 },
	'ms-dos-editor': { file: `${W31}/MORICONS.DLL`, index: 11 },
};

// Windows 95, 98 and ME share shell32 indexes; NT 4.0 and 2000 differ in a few
// modules (cmd.exe, taskmgr.exe, user32.dll) and paths.
function classicIcons(os) {
	const nt = os === 'winnt4' || os === 'win2k';
	const win = nt ? 'WINNT' : 'WINDOWS';
	const sys = nt ? 'WINNT/system32' : 'WINDOWS/SYSTEM';
	const app = nt ? sys : win;
	const acc = nt ? 'Program Files/Windows NT/Accessories' : 'Program Files/Accessories';
	const shell = (index) => ({ file: `${sys}/SHELL32.DLL`, index });
	const icons = {
		computer: { file: `${win}/EXPLORER.EXE`, index: 0 },
		explorer: { file: `${win}/EXPLORER.EXE`, index: 1 },
		network: shell(17),
		'recycle-bin': shell(31),
		'recycle-bin-full': shell(32),
		document: shell(0),
		'text-document': shell(1),
		application: shell(2),
		folder: shell(3),
		'folder-open': shell(4),
		'hard-disk': shell(8),
		printer: shell(16),
		'documents-menu': shell(20),
		'settings-menu': shell(21),
		'find-menu': shell(22),
		help: shell(23),
		run: shell(24),
		'shut-down': shell(27),
		desktop: shell(34),
		'control-panel': shell(35),
		'program-group': shell(36),
		progman: { file: `${app}/PROGMAN.EXE`, index: 0 },
		notepad: { file: `${app}/NOTEPAD.EXE`, index: 0 },
		wordpad: { file: `${acc}/WORDPAD.EXE`, index: 0 },
		paint: nt ? { file: `${sys}/MSPAINT.EXE`, index: 0 } : { file: `${acc}/MSPAINT.EXE`, index: 0 },
		calc: { file: `${app}/CALC.EXE`, index: 0 },
		charmap: { file: `${app}/CHARMAP.EXE`, index: 0 },
		solitaire: { file: `${app}/SOL.EXE`, index: 0 },
		minesweeper: { file: `${app}/WINMINE.EXE`, index: 0 },
		freecell: { file: `${app}/FREECELL.EXE`, index: 0 },
		skifree: { file: SKI, index: 0 },
		regedit: { file: `${win}/REGEDIT.EXE`, index: 0 },
		'add-remove-programs': { file: `${sys}/APPWIZ.CPL`, index: 0 },
		'date-time': { file: `${sys}/TIMEDATE.CPL`, index: 0 },
		// the Display applet icon is group id 40; in 98, ME and NT 4.0 the named
		// DSP_ICO_DSKDRV group sorts before it and takes index 0
		display: { file: `${sys}/DESK.CPL`, index: os === 'win95' || os === 'win2k' ? 0 : 1 },
		mplayer: nt ? { file: `${sys}/MPLAY32.EXE`, index: 0 } : { file: `${win}/MPLAYER.EXE`, index: 0 },
		volume: { file: `${app}/SNDVOL32.EXE`, index: 0 },
		'ms-dos': { file: `${sys}/PIFMGR.DLL`, index: 0 },
	};
	if (nt) {
		Object.assign(icons, {
			'command-prompt': { file: `${sys}/CMD.EXE`, index: 0 },
			taskmgr: { file: `${sys}/TASKMGR.EXE`, index: 0 },
			clipboard: { file: `${sys}/CLIPBRD.EXE`, index: 0 },
			information: { file: `${sys}/USER32.DLL`, index: os === 'winnt4' ? 5 : 4 },
		});
	} else {
		Object.assign(icons, {
			taskmgr: { file: `${win}/TASKMAN.EXE`, index: 0 },
			hearts: { file: `${win}/MSHEARTS.EXE`, index: 0 },
			information: { file: `${sys}/USER.EXE`, index: 4 },
		});
	}
	if (os !== 'win95') icons.clipboard = { file: `${app}/CLIPBRD.EXE`, index: 0 };
	if (os === 'winnt4') icons.clock = { file: `${sys}/CLOCK.EXE`, index: 0 };
	if (os === 'win98' || os === 'winme' || os === 'win2k') icons['my-documents'] = { file: `${sys}/MYDOCS.DLL`, index: 0 };
	if (os === 'win95') {
		// the win95 VM desktop shows this Recycle Bin (pixel exact), not shell32 31
		icons['recycle-bin'] = { file: `${sys}/COOL.DLL`, index: 20 };
		icons['recycle-bin-full'] = { file: `${sys}/COOL.DLL`, index: 21 };
	}
	icons.iexplore =
		os === 'winnt4'
			? { file: 'Program Files/Plus!/Microsoft Internet/IEXPLORE.EXE', index: 0 }
			: { file: 'Program Files/Internet Explorer/IEXPLORE.EXE', index: 0 };
	return icons;
}

const CLASSIC_IMAGES = {
	win95: 'images/win95.img',
	win98: 'images/win98.img',
	winme: 'images/winme.img',
	winnt4: 'images/winnt4.img',
	win2k: 'images/win2k.img',
};

const ICON_SETS = {
	win31: { image: 'images/win31.img', sizes: [32], maxBitCount: 4, icons: win31Icons },
	...Object.fromEntries(
		Object.entries(CLASSIC_IMAGES).map(([os, image]) => [
			os,
			{
				image,
				// every classic VM desktop runs at 16 colors, and the framebuffers match the
				// 4 bpp images; the 8 bpp ones differ
				sizes: [32, 16],
				maxBitCount: 4,
				icons: classicIcons(os),
				// Start button flag: explorer.exe RT_BITMAP 143, drawn with LR_LOADMAP3DCOLORS,
				// so its 192 gray becomes the button face; written with that gray transparent
				bitmaps: { 'start-flag': { file: `${os.startsWith('winnt') || os === 'win2k' ? 'WINNT' : 'WINDOWS'}/EXPLORER.EXE`, id: 143, transparent: [192, 192, 192] } },
			},
		]),
	),
};

if (argOf('--dump')) {
	dump(argOf('--dump'), argOf('--out') ?? '.');
} else if (argOf('--set') && argOf('--root')) {
	extractSet(argOf('--set'), argOf('--root'));
} else {
	console.error('usage: --set <name> --root <dir> | --dump <module> --out <dir>');
	process.exit(2);
}
