#!/usr/bin/env node
// Builds the per-era Control Panel item list from the real Windows files: applet names,
// descriptions and icons come from the .cpl modules and the shell folder DLLs on each
// vibeDOS disk image, and on NT 5 and later the folder items, their order of loading and
// the excluded .cpl files come from the edition's SOFTWARE hive
// (Explorer\ControlPanel\NameSpace, Control Panel\don't load).
//
// Writes public/icons/windows-real/cpl/<era>/<slug>-{32,16}.png (pixels copied from the
// RT_ICON images, nothing redrawn), a sources.json per era, and the generated module
// src/nt/controlPanelEraItems.ts.
//
// The root holds one directory per era with the files at their image paths in lower
// case, for example <root>/winxp/windows/system32/main.cpl. Pull them with
// `7z x <image> -ssc- -ir!<path>` on edge (FAT and single partition NTFS images) or with
// AsyncNtfsVolume range reads (tiny7 C: is the second MBR partition). Tiny10 keeps
// system files WOF compressed (LZX, 32 KiB chunks in the WofCompressedData stream);
// decompress them before running this. Hives: catalogs/<era>/packs/registry-hives.vpack.br.
//
// Usage:
//   node tooling/extract-control-panel-items.mjs --root <dir> --hives <dir>
//   (hives are <dir>/<era>-SOFTWARE.hive)

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { extractWinIconGroups, pickWinIconImage, encodeRgbaToPngBytes } = await import(
	join(repoRoot, 'src/nt/x86hle/peIconExtractor.ts')
);
const { parseRegfHive } = await import(join(repoRoot, 'src/nt/regfParser.ts'));

const args = process.argv.slice(2);
const argOf = (flag) => {
	const i = args.indexOf(flag);
	return i >= 0 ? args[i + 1] : undefined;
};
const root = argOf('--root');
const hiveDir = argOf('--hives');
if (!root || !hiveDir) {
	console.error('usage: --root <dir> --hives <dir>');
	process.exit(2);
}

// ---------------------------------------------------------------------------
// resource readers
// ---------------------------------------------------------------------------

function peResources(buf) {
	const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	if (buf.length < 64 || dv.getUint16(0, true) !== 0x5a4d) return [];
	const hdr = dv.getUint32(0x3c, true);
	if (hdr + 4 > buf.length) return [];
	if (dv.getUint16(hdr, true) === 0x454e) return neResources(buf, dv, hdr);
	if (dv.getUint32(hdr, true) !== 0x4550) return [];
	const nsec = dv.getUint16(hdr + 6, true);
	const optSize = dv.getUint16(hdr + 20, true);
	const opt = hdr + 24;
	const dirs = opt + (dv.getUint16(opt, true) === 0x20b ? 112 : 96);
	const rsrcRva = dv.getUint32(dirs + 16, true);
	const secs = [];
	for (let i = 0; i < nsec; i++) {
		const s = opt + optSize + i * 40;
		secs.push({ va: dv.getUint32(s + 12, true), vsize: dv.getUint32(s + 8, true), raw: dv.getUint32(s + 20, true), rsize: dv.getUint32(s + 16, true) });
	}
	const toOff = (rva) => {
		for (const s of secs) if (rva >= s.va && rva < s.va + Math.max(s.vsize, s.rsize)) return rva - s.va + s.raw;
		return -1;
	};
	const base = toOff(rsrcRva);
	if (!rsrcRva || base < 0) return [];
	const out = [];
	const walk = (off, path) => {
		const n = dv.getUint16(base + off + 12, true) + dv.getUint16(base + off + 14, true);
		for (let i = 0; i < n; i++) {
			const e = base + off + 16 + i * 8;
			const name = dv.getUint32(e, true);
			const target = dv.getUint32(e + 4, true);
			const key = name & 0x80000000 ? `#named${name & 0x7fffffff}` : name;
			if (target & 0x80000000) {
				walk(target & 0x7fffffff, [...path, key]);
				continue;
			}
			const o = toOff(dv.getUint32(base + target, true));
			if (o >= 0) out.push({ type: path[0], name: path[1], lang: key, ne: false, data: buf.subarray(o, o + dv.getUint32(base + target + 4, true)) });
		}
	};
	walk(0, []);
	return out;
}

function neResources(buf, dv, ne) {
	const table = ne + dv.getUint16(ne + 0x24, true);
	const shift = dv.getUint16(table, true);
	const out = [];
	for (let p = table + 2; ; ) {
		const type = dv.getUint16(p, true);
		if (!type) break;
		const count = dv.getUint16(p + 2, true);
		p += 8;
		for (let i = 0; i < count; i++, p += 12) {
			const off = dv.getUint16(p, true) << shift;
			const len = dv.getUint16(p + 2, true) << shift;
			const id = dv.getUint16(p + 6, true);
			out.push({ type: type & 0x8000 ? type & 0x7fff : -1, name: id & 0x8000 ? id & 0x7fff : -1, lang: 0, ne: true, data: buf.subarray(off, off + len) });
		}
	}
	return out;
}

// RT_STRING id -> text, preferring US English when a module carries several languages
function stringTable(buf) {
	const blocks = new Map();
	for (const r of peResources(buf)) {
		if (r.type !== 6) continue;
		const prev = blocks.get(r.name);
		if (!prev || r.lang === 0x409) blocks.set(r.name, r);
	}
	const strings = new Map();
	for (const [block, r] of blocks) {
		const d = r.data;
		let p = 0;
		for (let i = 0; i < 16 && p < d.length; i++) {
			let s = '';
			if (r.ne) {
				const len = d[p++];
				for (let k = 0; k < len; k++) s += String.fromCharCode(d[p + k]);
				p += len;
			} else {
				const len = d[p] | (d[p + 1] << 8);
				p += 2;
				for (let k = 0; k < len; k++) s += String.fromCharCode(d[p + k * 2] | (d[p + k * 2 + 1] << 8));
				p += len * 2;
			}
			if (s) strings.set((block - 1) * 16 + i, s.replace(/\0+$/, ''));
		}
	}
	return strings;
}

// ---------------------------------------------------------------------------
// files
// ---------------------------------------------------------------------------

function findFile(era, relPath) {
	let cur = join(root, era);
	for (const part of relPath.toLowerCase().split(/[\\/]+/).filter(Boolean)) {
		let names;
		try {
			names = readdirSync(cur);
		} catch {
			return null;
		}
		const hit = names.find((n) => n.toLowerCase() === part);
		if (!hit) return null;
		cur = join(cur, hit);
	}
	return existsSync(cur) ? cur : null;
}

const bytesCache = new Map();
function moduleBytes(path) {
	if (!bytesCache.has(path)) bytesCache.set(path, new Uint8Array(readFileSync(path)));
	return bytesCache.get(path);
}

// Vista and later keep the strings in <dir>\en-US\<name>.mui; Windows 10 1903 and later
// keep the icons in \Windows\SystemResources\<name>.mun
function stringSources(era, rel) {
	const parts = rel.split('/');
	const name = parts.pop();
	return [[...parts, 'en-us', `${name}.mui`].join('/'), rel].map((p) => findFile(era, p)).filter(Boolean);
}

function iconSources(era, rel) {
	const name = rel.split('/').pop();
	return [rel, `windows/systemresources/${name}.mun`].map((p) => findFile(era, p)).filter(Boolean);
}

function loadString(era, rel, id) {
	for (const path of stringSources(era, rel)) {
		const s = stringTable(moduleBytes(path)).get(id);
		if (s != null) return s;
	}
	return null;
}

// icon reference as the shell resolves it: a negative number is a resource id, a
// positive one the n-th RT_GROUP_ICON in resource order (ExtractIcon index)
function loadIconGroup(era, rel, ref) {
	for (const path of iconSources(era, rel)) {
		const groups = extractWinIconGroups(moduleBytes(path));
		if (groups.length === 0) continue;
		const group =
			typeof ref === 'string'
				? groups.find((g) => String(g.id).toLowerCase() === ref.toLowerCase())
				: ref < 0
					? groups.find((g) => g.id === -ref)
					: groups[ref];
		if (group) return { group, path };
	}
	return null;
}

// ---------------------------------------------------------------------------
// eras
// ---------------------------------------------------------------------------

const ERAS = {
	win95: { sys: 'windows/system', maxBitCount: 4 },
	win98: { sys: 'windows/system', maxBitCount: 4 },
	winme: { sys: 'windows/system', maxBitCount: 4 },
	winnt4: { sys: 'winnt/system32', maxBitCount: 4 },
	win2k: { sys: 'winnt/system32', maxBitCount: 4, hive: true },
	winxp: { sys: 'windows/system32', maxBitCount: 32, hive: true },
	win7: { sys: 'windows/system32', maxBitCount: 32, hive: true },
	win81: { sys: 'windows/system32', maxBitCount: 32, hive: true },
	win10: { sys: 'windows/system32', maxBitCount: 32, hive: true },
	win11: { sys: 'windows/system32', maxBitCount: 32, hive: true },
};

// CPlApplet entries: [file, applet index, name string id, info string id, icon resource id].
// The ids are what each module's CPL_INQUIRE reports (name and description sit next to
// each other in the string table, the icon is the group drawn in the folder). Applets a
// module hides on a PC without the hardware (PC Card and Power in main.cpl on 9x, Wireless
// Link in irprops.cpl) are left out.
const C = (file, applet, nameId, infoId, iconId, extra = {}) => ({ file, applet, nameId, infoId, iconId, ...extra });
const MAIN_9X = [
	C('main.cpl', 0, 100, 101, 100),
	C('main.cpl', 1, 102, 103, 200),
	C('main.cpl', 2, 104, 105, 300),
	C('main.cpl', 3, 106, 107, 400),
];
const CPLS = {
	win95: [
		C('access.cpl', 0, 4, 5, 110),
		C('appwiz.cpl', 0, 2001, 2002, 1500),
		C('desk.cpl', 0, 100, 101, 100),
		C('inetcpl.cpl', 0, 4312, 4313, 1313),
		C('intl.cpl', 0, 1, 2, 101),
		C('joy.cpl', 0, 1076, 1099, 102),
		...MAIN_9X,
		C('mlcfg32.cpl', 0, 24409, 24410, 129),
		C('mmsys.cpl', 0, 4867, 4868, 100),
		C('mmsys.cpl', 1, 4869, 4870, 101),
		C('modem.cpl', 0, 3018, 3019, 1000),
		C('netcpl.cpl', 0, 101, 102, 100),
		C('password.cpl', 0, 2002, 2003, 100),
		C('sysdm.cpl', 0, 200, 201, 600),
		C('sysdm.cpl', 1, 202, 203, 602),
		C('themes.cpl', 0, 2, 3, 101),
		C('timedate.cpl', 0, 300, 301, 200),
	],
	win98: [
		C('access.cpl', 0, 4, 5, 110),
		C('appwiz.cpl', 0, 2001, 2002, 1500),
		C('desk.cpl', 0, 41, 42, 40),
		C('inetcpl.cpl', 0, 4312, 4313, 1313),
		C('intl.cpl', 0, 1, 2, 101),
		C('joy.cpl', 0, 1076, 1099, 102),
		...MAIN_9X,
		C('mmsys.cpl', 0, 4867, 4868, 100),
		C('mmsys.cpl', 1, 4869, 4870, 101),
		C('modem.cpl', 0, 3018, 3019, 1000),
		C('netcpl.cpl', 0, 101, 102, 100),
		C('odbccp32.cpl', 0, 1408, 1312, 1439),
		C('password.cpl', 0, 2002, 2003, 100),
		C('powercfg.cpl', 0, 90, 91, 200),
		C('sticpl.cpl', 0, 1, 2, 101),
		C('sysdm.cpl', 0, 200, 201, 600),
		C('sysdm.cpl', 1, 202, 203, 602),
		C('telephon.cpl', 0, 512, 513, 514),
		C('themes.cpl', 0, 2, 3, 101),
		C('timedate.cpl', 0, 300, 301, 200),
	],
	winme: [
		C('access.cpl', 0, 4, 5, 110),
		C('appwiz.cpl', 0, 2001, 2002, 1500),
		C('desk.cpl', 0, 41, 42, 40),
		C('findfast.cpl', 0, 101, 102, 102),
		C('inetcpl.cpl', 0, 4312, 4313, 1313),
		C('intl.cpl', 0, 1, 2, 101),
		C('joy.cpl', 0, 1170, 1099, 102),
		...MAIN_9X,
		C('mmsys.cpl', 0, 4867, 4868, 99),
		C('modem.cpl', 0, 3018, 3019, 1000),
		C('mswebcpl.cpl', 0, 201, 202, 103),
		C('netcpl.cpl', 0, 101, 102, 100),
		C('odbccp32.cpl', 0, 1310, 1312, 1439),
		C('password.cpl', 0, 2002, 2003, 100),
		C('powercfg.cpl', 0, 90, 91, 200),
		C('sysdm.cpl', 0, 200, 201, 600),
		C('sysdm.cpl', 1, 202, 203, 602),
		C('telephon.cpl', 0, 512, 513, 514),
		C('themes.cpl', 0, 2, 3, 101),
		C('timedate.cpl', 0, 300, 301, 200),
		C('wuaucpl.cpl', 0, 300, 301, 200),
	],
	winnt4: [
		C('access.cpl', 0, 4, 5, 110),
		C('appwiz.cpl', 0, 2001, 2002, 1500),
		C('console.cpl', 0, 1, 2, 1),
		C('desk.cpl', 0, 41, 42, 40),
		C('devapps.cpl', 0, 1, 2, 168),
		C('devapps.cpl', 1, 138, 139, 105),
		C('devapps.cpl', 2, 51, 90, 108),
		C('inetcpl.cpl', 0, 100, 101, 400),
		C('intl.cpl', 0, 1, 2, 101),
		C('joy.cpl', 0, 4098, 4097, 100),
		...MAIN_9X,
		C('mlcfg32.cpl', 0, 24409, 24410, 129),
		C('mmsys.cpl', 0, 3001, 3002, 100),
		C('mmsys.cpl', 1, 4869, 4870, 101),
		C('modem.cpl', 0, 3018, 3019, 5100),
		C('ncpa.cpl', 0, 5001, 5002, 1001),
		C('ports.cpl', 0, 3, 4, 2),
		C('srvmgr.cpl', 0, 19410, 19411, 150),
		C('srvmgr.cpl', 1, 19412, 19413, 151),
		C('srvmgr.cpl', 2, 19414, 19415, 152),
		C('sysdm.cpl', 0, 1, 2, 1),
		C('telephon.cpl', 0, 512, 513, 514),
		C('timedate.cpl', 0, 300, 301, 200),
		// CPL_NEWINQUIRE fills the name in code; the module's dialog captions read "UPS"
		C('ups.cpl', 0, null, 600, 100, { name: 'UPS' }),
		C('wgpocpl.cpl', 0, 1200, 1201, 128),
	],
	win2k: [
		C('access.cpl', 0, 4, 5, 110),
		C('appwiz.cpl', 0, 2001, 2002, 1500),
		C('bdeadmin.cpl', 0, 35, 34, 'MAINICON'),
		C('desk.cpl', 0, 41, 42, 40),
		C('hdwwiz.cpl', 0, 1000, 1002, 100),
		C('inetcpl.cpl', 0, 4312, 4313, 1313),
		C('intl.cpl', 0, 1, 2, 200),
		C('joy.cpl', 0, 1170, 1099, 102),
		C('main.cpl', 0, 100, 101, 100),
		C('main.cpl', 1, 102, 103, 200),
		C('mmsys.cpl', 0, 5769, 5770, 3004),
		C('plugincpl131_01.cpl', 0, 1, 2, 5),
		C('powercfg.cpl', 0, 90, 91, 200),
		C('sticpl.cpl', 0, 1, 2, 101),
		C('sysdm.cpl', 0, 1, 2, 1),
		C('telephon.cpl', 0, 1, 2, 100),
		C('timedate.cpl', 0, 300, 301, 200),
		C('wuaucpl.cpl', 0, 100, 101, 102),
		// Folder Options is the second applet of appwiz.cpl on 2000 (string 2070, icon 1504)
		C('appwiz.cpl', 1, 2070, 2071, 1504),
	],
	winxp: [
		C('access.cpl', 0, 4, 5, 110),
		C('appwiz.cpl', 0, 2001, 2002, 1500),
		C('desk.cpl', 0, 41, 42, 40),
		C('hdwwiz.cpl', 0, 1000, 1002, 100),
		C('intl.cpl', 0, 1, 2, 200),
		C('main.cpl', 0, 100, 101, 100),
		C('main.cpl', 1, 102, 103, 200),
		C('mmsys.cpl', 0, 5771, 5772, 3004),
		C('powercfg.cpl', 0, 90, 91, 200),
		C('sysdm.cpl', 0, 1, 2, 1),
		C('timedate.cpl', 0, 300, 301, 200),
		C('wuaucpl.cpl', 0, 100, 101, 1),
	],
	win7: [],
	win81: [],
	win10: [],
	win11: [],
};

// Shell folders that 9x and NT 4.0 list beside the applets come from main.cpl above
// (Printers, Fonts). On NT 5 the Printers folder is a namespace junction without
// strings of its own; the shell names it from shell32.
const PRINTERS = {
	win2k: { nameId: 9301, infoId: 30347, iconId: 138 },
	winxp: { nameId: 9319, infoId: 12696, iconId: 138 },
};

// modules whose CPlApplet reports no applet on a VM without the hardware or service,
// or that the folder shows elsewhere
const SKIPPED_CPLS = {
	win2k: {
		'irprops.cpl': 'Wireless Link needs an infrared port',
		'nwc.cpl': 'Client Service for NetWare is not installed',
		'ncpa.cpl': 'Network and Dial-up Connections is the namespace folder',
		'odbccp32.cpl': 'Data Sources (ODBC) lives in Administrative Tools on 2000',
	},
	winxp: { 'ncpa.cpl': 'Network Connections is the namespace folder' },
};

// namespace items that only appear with hardware a desktop VM does not have
const HARDWARE_ONLY = new Set([
	'Microsoft.MobilityCenter',
	'Microsoft.Infrared',
	'Microsoft.TabletPCSettings',
	'Microsoft.PenAndTouch',
	'Microsoft.NetworkMap',
]);

// ---------------------------------------------------------------------------
// hive
// ---------------------------------------------------------------------------

function hiveKey(key, path) {
	let k = key;
	for (const p of path.split('\\')) {
		k = k?.subkeys.find((s) => s.name.toLowerCase() === p.toLowerCase());
		if (!k) return null;
	}
	return k;
}

function hiveValue(key, name) {
	const v = key?.values.find((x) => x.name.toLowerCase() === name.toLowerCase());
	const d = v?.value;
	return typeof d === 'object' && d && 'data' in d ? d.data : d;
}

// "@%SystemRoot%\system32\shell32.dll,-22985#immutable1" -> { rel, id: -22985 }
function parseResourceRef(era, ref) {
	if (typeof ref !== 'string' || !ref) return null;
	const body = ref.replace(/^@/, '').replace(/#.*$/, '');
	const comma = body.lastIndexOf(',');
	let mod = (comma > 0 && /^\s*-?\d+\s*$/.test(body.slice(comma + 1)) ? body.slice(0, comma) : body).trim();
	const num = comma > 0 && /^\s*-?\d+\s*$/.test(body.slice(comma + 1)) ? Number(body.slice(comma + 1)) : 0;
	const winDir = ERAS[era].sys.split('/')[0];
	mod = mod
		.replace(/^%systemroot%/i, winDir)
		.replace(/^[a-z]:\\(windows|winnt)/i, winDir)
		.replace(/^%programfiles%/i, 'program files');
	if (!/[\\/]/.test(mod)) mod = `${ERAS[era].sys}/${mod}`;
	return { rel: mod.replace(/\\/g, '/').toLowerCase(), id: num };
}

// ---------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------

// XP keeps the category view assignment in "{305CA226-...} 2", Vista and later in
// System.ControlPanel.Category; -1 (stored as 4294967295) means no category
const XP_CATEGORY = '{305CA226-D286-468e-B848-2B2E8E697B74} 2';
const parseCategories = (v) =>
	v == null
		? []
		: String(v)
				.split(',')
				.map(Number)
				.filter((n) => Number.isFinite(n) && n >= 0 && n < 0xffffffff);

const slugOf = (s) => s.toLowerCase().replace(/&/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clean = (s) => s.replace(/&(?!&)/g, '').replace(/\s+$/, '').replace(/^\s+/, '');

function writeIcon(era, item, found, sources, outDir, sizes = [32, 16]) {
	const { maxBitCount } = ERAS[era];
	const files = {};
	for (const size of sizes) {
		const img = pickWinIconImage(found.group, size, maxBitCount);
		if (!img) throw new Error(`${era}/${item.name}: icon group ${found.group.id} has no image`);
		let { rgba, width } = img;
		let derived;
		if (width !== size) {
			// no native image at this size: the folder shrinks the large image with
			// COLORONCOLOR StretchBlt, which keeps every n-th pixel
			const step = width / size;
			const out = new Uint8ClampedArray(size * size * 4);
			for (let y = 0; y < size; y++) {
				for (let x = 0; x < size; x++) {
					const s = (Math.floor(y * step) * width + Math.floor(x * step)) * 4;
					out.set(rgba.subarray(s, s + 4), (y * size + x) * 4);
				}
			}
			rgba = out;
			derived = `every ${step}th pixel of the ${width}x${img.height} image`;
			width = size;
		}
		const file = `${item.slug}-${size}.png`;
		writeFileSync(join(outDir, file), encodeRgbaToPngBytes(size, size, rgba));
		sources[file] = {
			module: found.path.slice(join(root, era).length + 1),
			groupId: found.group.id,
			groupIndex: found.group.index,
			iconId: img.resourceId,
			bitCount: img.bitCount,
			...(derived ? { derived } : {}),
		};
		files[size] = `/icons/windows-real/cpl/${era}/${file}`;
	}
	return files;
}

// XP category view: shell32 icons beside the category links (48x48 in the view)
const XP_CATEGORY_ICONS = {
	appearance: 270,
	'printers-hardware': 272,
	'network-internet': 273,
	'user-accounts': 279,
	programs: 271,
	'clock-region': 276,
	sounds: 277,
	accessibility: 268,
	'system-security': 275,
};

const result = {};
const categoryIcons = { winxp: {} };
{
	const outDir = join(repoRoot, 'public/icons/windows-real/cpl/winxp');
	mkdirSync(outDir, { recursive: true });
	const sources = {};
	const rel = `${ERAS.winxp.sys}/shell32.dll`;
	for (const [cat, id] of Object.entries(XP_CATEGORY_ICONS)) {
		const found = loadIconGroup('winxp', rel, -id);
		if (!found) throw new Error(`winxp category ${cat}: shell32 icon ${id} missing`);
		const files = writeIcon('winxp', { slug: `category-${cat}`, name: cat }, found, sources, outDir, [48, 32]);
		categoryIcons.winxp[cat] = { icon48: files[48], icon32: files[32] };
	}
	writeFileSync(join(outDir, 'categories.json'), JSON.stringify({ sources }, null, '\t') + '\n');
}
for (const [era, conf] of Object.entries(ERAS)) {
	const outDir = join(repoRoot, 'public/icons/windows-real/cpl', era);
	mkdirSync(outDir, { recursive: true });
	const sources = {};
	const items = [];
	const skipped = [];
	const used = new Set();
	const push = (item, found) => {
		let slug = slugOf(item.name);
		while (used.has(slug)) slug += '-2';
		used.add(slug);
		item.slug = slug;
		const icons = writeIcon(era, item, found, sources, outDir);
		items.push({ ...item, icon32: icons[32], icon16: icons[16] });
	};

	let dontLoad = new Set();
	const cplCategories = new Map();
	let hive = null;
	if (conf.hive) {
		hive = parseRegfHive(new Uint8Array(readFileSync(join(hiveDir, `${era}-SOFTWARE.hive`)))).root;
		const k = hiveKey(hive, "Microsoft\\Windows\\CurrentVersion\\Control Panel\\don't load");
		dontLoad = new Set((k?.values ?? []).map((v) => v.name.toLowerCase()));
		const ext = hiveKey(hive, 'Microsoft\\Windows\\CurrentVersion\\Control Panel\\Extended Properties');
		for (const sub of ext?.subkeys ?? []) {
			if (sub.name !== XP_CATEGORY && sub.name !== 'System.ControlPanel.Category') continue;
			for (const v of sub.values) cplCategories.set(v.name.split('\\').pop().toLowerCase(), hiveValue(sub, v.name));
		}
	}

	for (const c of CPLS[era]) {
		const rel = `${conf.sys}/${c.file}`;
		if (!findFile(era, rel)) {
			skipped.push(`${c.file}: not on the disk`);
			continue;
		}
		if (dontLoad.has(c.file)) {
			skipped.push(`${c.file}: listed under don't load`);
			continue;
		}
		const name = c.name ?? loadString(era, rel, c.nameId);
		const description = loadString(era, rel, c.infoId);
		if (name == null || description == null) throw new Error(`${era}/${c.file}: string ${c.nameId}/${c.infoId} missing`);
		const found = loadIconGroup(era, rel, typeof c.iconId === 'string' ? c.iconId : -c.iconId);
		if (!found) throw new Error(`${era}/${c.file}: icon ${c.iconId} missing`);
		push(
			{
				kind: 'cpl',
				name: clean(name),
				description: clean(description),
				module: c.file,
				applet: c.applet,
				category: parseCategories(cplCategories.get(c.file)),
			},
			found,
		);
	}
	for (const [file, why] of Object.entries(SKIPPED_CPLS[era] ?? {})) skipped.push(`${file}: ${why}`);

	if (hive) {
		const ns = hiveKey(hive, 'Microsoft\\Windows\\CurrentVersion\\Explorer\\ControlPanel\\NameSpace');
		for (const sub of ns?.subkeys ?? []) {
			// junction keys are named by CLSID; the Printers key is named "Printers" and
			// holds the CLSID as its default value
			const keyDefault = hiveValue(sub, '');
			const clsidName = sub.name.startsWith('{') ? sub.name : typeof keyDefault === 'string' && keyDefault.startsWith('{') ? keyDefault : sub.name;
			if (clsidName.toUpperCase() === '{2227A280-3AEA-1069-A2DE-08002B30309D}' && PRINTERS[era]) {
				const p = PRINTERS[era];
				const rel = `${conf.sys}/shell32.dll`;
				push(
					{
						kind: 'folder',
						name: loadString(era, rel, p.nameId),
						description: loadString(era, rel, p.infoId),
						clsid: clsidName,
						category: parseCategories(hiveValue(hiveKey(hive, `Classes\\CLSID\\${clsidName}`), XP_CATEGORY)),
					},
					loadIconGroup(era, rel, -p.iconId),
				);
				continue;
			}
			const clsid = hiveKey(hive, `Classes\\CLSID\\${clsidName}`);
			if (!clsid) continue;
			const appName = hiveValue(clsid, 'System.ApplicationName');
			const nameRef = parseResourceRef(era, hiveValue(clsid, 'LocalizedString'));
			const infoRaw = hiveValue(clsid, 'InfoTip');
			const iconRef = parseResourceRef(era, hiveValue(hiveKey(clsid, 'DefaultIcon'), ''));
			if (!iconRef) continue;
			// Vista and later list only items with a canonical name; the rest are shell
			// helpers (View Available Networks) or stubs left for older code
			if (era !== 'win2k' && era !== 'winxp' && !appName) continue;
			if (appName && HARDWARE_ONLY.has(appName)) {
				skipped.push(`${clsidName} ${appName}: needs hardware the VM lacks`);
				continue;
			}
			const name = nameRef ? loadString(era, nameRef.rel, -nameRef.id) : hiveValue(clsid, '');
			const infoRef = parseResourceRef(era, infoRaw);
			const description = typeof infoRaw === 'string' && infoRaw.startsWith('@') ? loadString(era, infoRef.rel, -infoRef.id) : infoRaw ?? '';
			const found = loadIconGroup(era, iconRef.rel, iconRef.id);
			if (!name || !found) {
				skipped.push(`${clsidName} ${appName ?? hiveValue(clsid, '') ?? ''}: ${!name ? 'string' : 'icon'} module not on the disk`);
				continue;
			}
			const cat = parseCategories(hiveValue(clsid, XP_CATEGORY) ?? hiveValue(clsid, 'System.ControlPanel.Category'));
			push(
				{
					kind: 'folder',
					name: clean(name),
					description: clean(description ?? ''),
					clsid: clsidName,
					...(appName ? { canonicalName: appName } : {}),
					category: cat,
				},
				found,
			);
		}
	}

	items.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
	writeFileSync(join(outDir, 'sources.json'), JSON.stringify({ sources, skipped }, null, '\t') + '\n');
	result[era] = items.map(({ slug, ...rest }) => ({ id: slug, ...rest }));
	console.log(`${era}: ${items.length} items, ${skipped.length} skipped`);
}

const header = [
	'// Generated by tooling/extract-control-panel-items.mjs from the Control Panel modules and',
	'// SOFTWARE hives of each era\'s disk image. Do not edit by hand; rerun the tool.',
	'',
	'export interface ControlPanelEraItem {',
	'\tid: string;',
	'\tkind: \'cpl\' | \'folder\';',
	'\tname: string;',
	'\tdescription: string;',
	'\t// .cpl file and CPlApplet index for applets, CLSID for namespace folders',
	'\tmodule?: string;',
	'\tapplet?: number;',
	'\tclsid?: string;',
	'\tcanonicalName?: string;',
	'\t// System.ControlPanel.Category values (1 appearance, 2 hardware and sound, 3 network,',
	'\t// 5 system and security, 6 clock and region, 7 ease of access, 8 programs, 9 user accounts)',
	'\tcategory: number[];',
	'\ticon32: string;',
	'\ticon16: string;',
	'}',
	'',
	'export const CONTROL_PANEL_ERA_ITEMS: Readonly<Record<string, readonly ControlPanelEraItem[]>> = ',
].join('\n');
const lit = (v, indent) => {
	const pad = '\t'.repeat(indent);
	if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
	if (typeof v === 'number') return String(v);
	if (Array.isArray(v)) {
		if (v.every((x) => typeof x !== 'object')) return `[${v.map((x) => lit(x, 0)).join(', ')}]`;
		return `[\n${v.map((x) => `${pad}\t${lit(x, indent + 1)},\n`).join('')}${pad}]`;
	}
	const keys = Object.keys(v);
	return `{\n${keys.map((k) => `${pad}\t${/^[a-z][a-zA-Z0-9]*$/.test(k) ? k : `'${k}'`}: ${lit(v[k], indent + 1)},\n`).join('')}${pad}}`;
};
const body = lit(result, 0);
const categoryHeader = [
	'',
	'',
	'// category view icons by ControlPanelCategoryId',
	'export const CONTROL_PANEL_CATEGORY_ICONS: Readonly<Record<string, Readonly<Record<string, { icon48: string; icon32: string }>>>> = ',
].join('\n');
writeFileSync(
	join(repoRoot, 'src/nt/controlPanelEraItems.ts'),
	`${header}${body};${categoryHeader}${lit(categoryIcons, 0)};\n`,
);
