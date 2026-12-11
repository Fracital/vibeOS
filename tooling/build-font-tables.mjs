#!/usr/bin/env node
// Builds the compact VFNT era font tables in src/nt/fonts/ from free fonts.
//
// Sources (see src/nt/fonts/LICENSE for the license of each):
//   Wine 10.0 fonts (Debian fonts-wine, /usr/share/wine/fonts): System, MS Sans Serif,
//     Fixedsys, Courier, Small Fonts raster fonts, Tahoma, Marlett, Symbol, Wingdings, Webdings
//   Liberation 2.1.5 (Debian fonts-liberation): Arial, Times New Roman, Courier New metrics
//   DejaVu Sans Mono 2.37 (Debian fonts-dejavu-mono): Lucida Console stand-in
//   Bochs/LGPL VGA BIOS (scripts/v86/bios/bochs-vgabios.bin): Terminal cp437 glyphs
//   --extra=DIR holds the downloaded fonts: Selawik 1.01 (Segoe UI), Carlito 20230309
//     (Calibri), Cascadia Mono 2407.24 (Consolas), Fira Sans (Trebuchet MS), Libre Franklin
//     Medium (Franklin Gothic Medium), Symbola 2.60 (Segoe UI Symbol, dingbat fallbacks)
//   --dingbats=FILE is a JSON map of Wingdings/Webdings codes to Unicode (Unicode 7.0
//     L2/11-052 mapping as tabulated on Wikipedia)
//
// usage: node tooling/build-font-tables.mjs --extra=DIR --dingbats=FILE [--out=src/nt/fonts]

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const repoRoot = resolve(import.meta.dirname, '..');
const fe = await import(join(repoRoot, 'src/nt/fontEngine.ts'));
const { WinFontFace, parseTrueType, parseFon, encodeVfnt, encodeBase64, bitmapFaceFromFnt } = fe;

const args = Object.fromEntries(
	process.argv.slice(2).map((a) => {
		const [k, ...v] = a.replace(/^--/, '').split('=');
		return [k, v.join('=')];
	}),
);
const extraDir = args.extra;
const dingbatsPath = args.dingbats;
const outDir = resolve(args.out || join(repoRoot, 'src/nt/fonts'));
if (!extraDir || !dingbatsPath) {
	console.error('usage: build-font-tables.mjs --extra=DIR --dingbats=FILE [--out=DIR]');
	process.exit(2);
}
const WINE = '/usr/share/wine/fonts';
const LIB = '/usr/share/fonts/truetype/liberation';
const DEJAVU = '/usr/share/fonts/truetype/dejavu';

const read = (p) => new Uint8Array(readFileSync(p));
const ttf = (p) => {
	const faces = parseTrueType(read(p), p);
	if (faces.length === 0) throw new Error(`no face in ${p}`);
	return faces[0];
};

// ---------------------------------------------------------------------------
// code point sets
// ---------------------------------------------------------------------------

const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const TEXT_CODES = [
	...range(0x20, 0x7e),
	...range(0xa0, 0x17f),
	0x192,
	0x2c6,
	0x2c7,
	...range(0x2d8, 0x2dd),
	0x3a9,
	0x3c0,
	0x2013,
	0x2014,
	...range(0x2018, 0x201e),
	...range(0x2020, 0x2022),
	0x2026,
	0x2030,
	0x2039,
	0x203a,
	0x20ac,
	0x2122,
	...range(0x2190, 0x2195),
	0x2212,
	0x221a,
	0x221e,
	0x2248,
	0x2260,
	0x2264,
	0x2265,
	0x25a0,
	0x25a1,
	0x25b2,
	0x25ba,
	0x25bc,
	0x25c4,
	0x25cf,
	0xfb01,
	0xfb02,
];
const MONO_CODES = [...TEXT_CODES, ...range(0x2500, 0x257f), ...range(0x2580, 0x259f)];
const SYMBOL_UI_CODES = [
	...range(0x2190, 0x21ff),
	...range(0x2200, 0x22ff),
	...range(0x2460, 0x24ff),
	...range(0x25a0, 0x25ff),
	...range(0x2600, 0x26ff),
	...range(0x2700, 0x27bf),
	...range(0x2b00, 0x2b59),
];

// ---------------------------------------------------------------------------
// face building
// ---------------------------------------------------------------------------

function scaleOutline(o, kx, ky = kx) {
	if (!o) return null;
	const xs = Float32Array.from(o.xs, (v) => v * kx);
	const ys = Float32Array.from(o.ys, (v) => v * ky);
	return fe.finishOutline(xs, ys, o.on, o.ends);
}

function makeFace(meta, glyphs, cmap, kerning = new Map(), strikes = []) {
	return new WinFontFace({
		...meta,
		numGlyphs: glyphs.length,
		cmap,
		advances: Uint16Array.from(glyphs.map((g) => Math.max(0, Math.round(g.advance)))),
		lsbs: Int16Array.from(glyphs.map((g) => Math.round(g.lsb))),
		kerning,
		strikes,
		outlineSource: (gid) => glyphs[gid]?.outline ?? null,
	});
}

function subset(face, codes, meta, strikeSpec) {
	const glyphs = [{ outline: face.outline(0), advance: face.advances[0] ?? 0, lsb: face.lsbs[0] ?? 0 }];
	const gidMap = new Map([[0, 0]]);
	const cmap = new Map();
	for (const cp of codes) {
		const old = face.cmap.get(cp);
		if (old === undefined) continue;
		let nid = gidMap.get(old);
		if (nid === undefined) {
			nid = glyphs.length;
			gidMap.set(old, nid);
			glyphs.push({ outline: face.outline(old), advance: face.advances[old], lsb: face.lsbs[old] });
		}
		cmap.set(cp, nid);
	}
	const kerning = new Map();
	for (const [k, v] of face.kerning) {
		const l = gidMap.get(Math.floor(k / 65536));
		const r = gidMap.get(k % 65536);
		if (l !== undefined && r !== undefined) kerning.set(l * 65536 + r, v);
	}
	const strikes = [];
	for (const s of face.strikes) {
		const glyphsOut = new Map();
		for (const [g, bg] of s.glyphs) {
			const n = gidMap.get(g);
			if (n !== undefined) glyphsOut.set(n, bg);
		}
		strikes.push({ ...s, glyphs: glyphsOut });
	}
	const metrics = { ...face.metrics, ...(meta.metrics ?? {}) };
	if (meta.legacyAvg && meta.metrics?.avgCharWidth === undefined) metrics.avgCharWidth = legacyAverageWidth(face);
	const out = makeFace(
		{
			id: meta.id,
			family: meta.family,
			sourceFamily: `${meta.family} (free substitute)`,
			style: meta.style ?? face.style,
			fullName: meta.fullName ?? `${meta.family}${(meta.style ?? face.style) === 'Regular' ? '' : ' ' + (meta.style ?? face.style)}`,
			weight: meta.weight ?? face.weight,
			italic: meta.italic ?? face.italic,
			kind: 'outline',
			charset: meta.charset ?? 0,
			pitchAndFamily: meta.pitchAndFamily,
			fixedPitch: (meta.pitchAndFamily & 3) === 1,
			metrics,
			advanceOverride: meta.advanceOverride ?? 0,
			scaleX: meta.scaleX ?? 1,
			symbolCmap: meta.symbolCmap ?? false,
		},
		glyphs,
		cmap,
		kerning,
		strikes,
	);
	if (strikeSpec) addHintedStrikes(out, strikeSpec.path, strikeSpec.sizes, codes);
	return out;
}

// fonts of the Windows 3.1 to XP era store xAvgCharWidth with the OS/2 v0
// formula (lowercase letters and space weighted by English frequency), and
// GDI reports it as tmAveCharWidth; newer free fonts average every glyph
const AVG_WEIGHTS = { a: 64, b: 14, c: 27, d: 35, e: 100, f: 20, g: 14, h: 42, i: 63, j: 3, k: 6, l: 35, m: 20, n: 56, o: 56, p: 17, q: 4, r: 49, s: 56, t: 71, u: 31, v: 10, w: 18, x: 3, y: 18, z: 2, ' ': 166 };

function legacyAverageWidth(face) {
	let sum = 0;
	for (const [c, w] of Object.entries(AVG_WEIGHTS)) sum += face.advanceUnits(face.glyphIndex(c.charCodeAt(0))) * w;
	return Math.round(sum / 1000);
}

function addHintedStrikes(face, path, sizes, codes) {
	const present = codes.filter((c) => face.cmap.has(c) && c !== 0x20);
	const json = execFileSync('python3', ['-I', join(repoRoot, 'tooling/font-strikes.py'), path, sizes.join(','), present.map((c) => c.toString(16)).join(',')], {
		maxBuffer: 256 * 1024 * 1024,
	}).toString('utf8');
	const data = JSON.parse(json);
	const m = face.metrics;
	for (const size of sizes) {
		const glyphs = new Map();
		for (const [cp, advance, w, h, left, top, hex] of data[String(size)]) {
			const gid = face.cmap.get(cp);
			const bits = new Uint8Array(hex.length / 2);
			for (let i = 0; i < bits.length; i++) bits[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
			glyphs.set(gid, { advance, w, h, left, top, bits });
		}
		const space = face.cmap.get(0x20);
		if (space !== undefined) {
			const adv = Math.round((face.advanceOverride || face.advances[space]) * size / m.upem);
			glyphs.set(space, { advance: adv, w: 0, h: 0, left: 0, top: 0, bits: new Uint8Array(0) });
		}
		const asc = Math.round((m.winAscent * size) / m.upem);
		const desc = Math.round((m.winDescent * size) / m.upem);
		face.strikes.push({ ppem: size, height: asc + desc, ascent: asc, internalLeading: asc + desc - size, externalLeading: 0, avgWidth: 0, maxWidth: 0, glyphs });
	}
}

function symbolSourceGlyph(symbola, uni, targetUpem) {
	const gid = symbola.cmap.get(uni);
	if (gid === undefined) return null;
	const k = targetUpem / symbola.metrics.upem;
	const o = symbola.outline(gid);
	return { outline: scaleOutline(o, k), advance: symbola.advances[gid] * k, lsb: (o ? o.xMin : 0) * k };
}

// a symbol-charset face for 0x20..0xff: the Wine glyph when Wine draws it, else
// the Unicode 7.0 equivalent from Symbola, else a solid diamond (never a box)
function dingbatFace(meta, base, map, symbola) {
	const upem = base ? base.metrics.upem : 2048;
	const glyphs = [{ outline: null, advance: upem / 2, lsb: 0 }];
	const cmap = new Map();
	let fromWine = 0;
	let fromSymbola = 0;
	let placeholders = 0;
	for (let code = 0x20; code <= 0xff; code++) {
		let g = null;
		if (code === 0x20) g = { outline: null, advance: upem / 4, lsb: 0 };
		if (!g && base) {
			const bg = base.glyphIndex(code);
			if (bg !== 0 && base.outline(bg)) {
				g = { outline: base.outline(bg), advance: base.advances[bg], lsb: base.lsbs[bg] };
				fromWine++;
			}
		}
		if (!g && map[code]) {
			g = symbolSourceGlyph(symbola, map[code], upem);
			if (g && g.outline) fromSymbola++;
			else g = null;
		}
		if (!g) {
			g = symbolSourceGlyph(symbola, 0x25c6, upem);
			placeholders++;
		}
		cmap.set(0xf000 | code, glyphs.length);
		glyphs.push(g);
	}
	const m = base ? { ...base.metrics } : { ...symbola.metrics, upem, winAscent: 1800, winDescent: 400 };
	console.log(`  ${meta.family}: ${fromWine} Wine glyphs, ${fromSymbola} Symbola glyphs, ${placeholders} diamond placeholders`);
	return makeFace(
		{
			id: meta.id,
			family: meta.family,
			sourceFamily: base ? `${base.family} + Symbola` : 'Symbola',
			style: 'Regular',
			fullName: meta.family,
			weight: 400,
			italic: false,
			kind: 'outline',
			charset: 2,
			pitchAndFamily: 0x02,
			fixedPitch: false,
			metrics: { ...m, firstChar: 0xf020, lastChar: 0xf0ff, defaultChar: 0xf020, breakChar: 0xf020 },
			symbolCmap: true,
		},
		glyphs,
		cmap,
	);
}

function symbolFontFace(base) {
	const glyphs = [{ outline: null, advance: base.advances[0], lsb: 0 }];
	const cmap = new Map();
	for (let code = 0x20; code <= 0xff; code++) {
		const g = base.cmap.get(code);
		if (g === undefined) continue;
		cmap.set(0xf000 | code, glyphs.length);
		glyphs.push({ outline: base.outline(g), advance: base.advances[g], lsb: base.lsbs[g] });
	}
	return makeFace(
		{
			id: 'symbol-regular',
			family: 'Symbol',
			sourceFamily: 'Wine Symbol',
			style: 'Regular',
			fullName: 'Symbol',
			weight: 400,
			italic: false,
			kind: 'outline',
			charset: 2,
			pitchAndFamily: 0x12,
			fixedPitch: false,
			metrics: { ...base.metrics, firstChar: 0xf020, lastChar: 0xf0ff, defaultChar: 0xf020, breakChar: 0xf020 },
			symbolCmap: true,
		},
		glyphs,
		cmap,
	);
}

function marlettFace(base) {
	const glyphs = [{ outline: null, advance: base.advances[0], lsb: 0 }];
	const cmap = new Map();
	for (const [cp, g] of [...base.cmap.entries()].sort((a, b) => a[0] - b[0])) {
		cmap.set(0xf000 | (cp & 0xff), glyphs.length);
		glyphs.push({ outline: base.outline(g), advance: base.advances[g], lsb: base.lsbs[g] });
	}
	return makeFace(
		{
			id: 'marlett-regular',
			family: 'Marlett',
			sourceFamily: 'Wine Marlett',
			style: 'Regular',
			fullName: 'Marlett',
			weight: 400,
			italic: false,
			kind: 'outline',
			charset: 2,
			pitchAndFamily: 0x02,
			fixedPitch: false,
			metrics: { ...base.metrics },
			symbolCmap: true,
		},
		glyphs,
		cmap,
	);
}

function rasterFamily(file, family, pitchAndFamily) {
	const faces = parseFon(read(join(WINE, file)), file);
	for (const f of faces) {
		f.id = `${family.toLowerCase().replace(/\s+/g, '-')}-${f.weight >= 600 ? 'bold' : 'regular'}`;
		f.family = family;
		f.fullName = family;
		f.pitchAndFamily = pitchAndFamily;
	}
	return faces;
}

// Terminal: the cp437 8x8, 8x14 and 8x16 tables of the LGPL VGA BIOS, plus the
// 8x12 default Windows size cut from the 8x14 cell
function terminalFace() {
	const rom = read(join(repoRoot, 'scripts/v86/bios/bochs-vgabios.bin'));
	const find = (pat, height) => {
		for (let i = 0; i + pat.length < rom.length; i++) {
			let ok = true;
			for (let k = 0; k < pat.length && ok; k++) ok = rom[i + k] === pat[k];
			if (ok) {
				const start = i - 0x41 * height;
				if (start >= 0) return start;
			}
		}
		throw new Error(`font table ${height} not found`);
	};
	const t16 = find([0x00, 0x00, 0x10, 0x38, 0x6c, 0xc6, 0xc6, 0xfe, 0xc6, 0xc6, 0xc6, 0xc6, 0x00, 0x00, 0x00, 0x00], 16);
	const t14 = find([0x00, 0x00, 0x10, 0x38, 0x6c, 0xc6, 0xc6, 0xfe, 0xc6, 0xc6, 0xc6, 0x00, 0x00, 0x00], 14);
	const t8 = find([0x30, 0x78, 0xcc, 0xcc, 0xfc, 0xcc, 0xcc, 0x00], 8);
	const strike = (table, srcH, rows0, h, ascent) => {
		const glyphs = new Map();
		for (let c = 0; c < 256; c++) {
			const bits = new Uint8Array(h);
			for (let y = 0; y < h; y++) bits[y] = rom[table + c * srcH + rows0 + y];
			glyphs.set(c, { advance: 8, w: 8, h, left: 0, top: ascent, bits });
		}
		return { ppem: h, height: h, ascent, internalLeading: 0, externalLeading: 0, avgWidth: 8, maxWidth: 8, glyphs };
	};
	const strikes = [strike(t8, 8, 0, 8, 7), strike(t14, 14, 1, 12, 10), strike(t14, 14, 0, 14, 12), strike(t16, 16, 0, 16, 12)];
	const res = strikes.map((s) => ({
		face: 'Terminal',
		weight: 400,
		italic: false,
		charset: 255,
		pitchAndFamily: 0x31,
		fixedPitch: true,
		firstChar: 0,
		lastChar: 255,
		defaultChar: 0x3f,
		breakChar: 0x20,
		points: 9,
		strike: s,
	}));
	const f = bitmapFaceFromFnt(res, 'terminal-regular');
	f.pitchAndFamily = 0x31;
	return f;
}

// ---------------------------------------------------------------------------
// tables per era group
// ---------------------------------------------------------------------------

const dingbats = JSON.parse(readFileSync(dingbatsPath, 'utf8'));
const symbola = ttf(join(extraDir, 'Symbola_hint.ttf'));
// 8, 9, 10 and 12 point at 96 dpi
const STRIKE_SIZES = [11, 12, 13, 16];

function styleMeta(family, style, pf, extra = {}) {
	const id = `${family}-${style}`.toLowerCase().replace(/\s+/g, '-');
	const weight = /bold/i.test(style) ? 700 : 400;
	return { id, family, style, weight, italic: /italic/i.test(style), pitchAndFamily: pf, legacyAvg: !/^(Segoe UI|Calibri|Consolas)/.test(family), ...extra };
}

function liberation(family, file, style, pf, codes) {
	const path = join(LIB, file);
	const strikes = /italic/i.test(style) ? null : { path, sizes: STRIKE_SIZES };
	return subset(ttf(path), codes, styleMeta(family, style, pf), strikes);
}

console.log('classic group');
const classic = [
	...rasterFamily('vgasys.fon', 'System', 0x22),
	...rasterFamily('sserife.fon', 'MS Sans Serif', 0x22),
	...rasterFamily('vgafix.fon', 'Fixedsys', 0x31),
	...rasterFamily('coure.fon', 'Courier', 0x31),
	...rasterFamily('smalle.fon', 'Small Fonts', 0x22),
	terminalFace(),
	marlettFace(ttf(join(WINE, 'marlett.ttf'))),
	symbolFontFace(ttf(join(WINE, 'symbol.ttf'))),
	dingbatFace({ id: 'wingdings-regular', family: 'Wingdings' }, ttf(join(WINE, 'wingding.ttf')), dingbats['Wingdings'], symbola),
	dingbatFace({ id: 'wingdings-2-regular', family: 'Wingdings 2' }, null, dingbats['Wingdings 2'], symbola),
	dingbatFace({ id: 'wingdings-3-regular', family: 'Wingdings 3' }, null, dingbats['Wingdings 3'], symbola),
	dingbatFace({ id: 'webdings-regular', family: 'Webdings' }, ttf(join(WINE, 'webdings.ttf')), dingbats['Webdings'], symbola),
];

console.log('core group');
const core = [
	liberation('Arial', 'LiberationSans-Regular.ttf', 'Regular', 0x22, TEXT_CODES),
	liberation('Arial', 'LiberationSans-Bold.ttf', 'Bold', 0x22, TEXT_CODES),
	liberation('Arial', 'LiberationSans-Italic.ttf', 'Italic', 0x22, TEXT_CODES),
	liberation('Arial', 'LiberationSans-BoldItalic.ttf', 'Bold Italic', 0x22, TEXT_CODES),
	liberation('Times New Roman', 'LiberationSerif-Regular.ttf', 'Regular', 0x12, TEXT_CODES),
	liberation('Times New Roman', 'LiberationSerif-Bold.ttf', 'Bold', 0x12, TEXT_CODES),
	liberation('Times New Roman', 'LiberationSerif-Italic.ttf', 'Italic', 0x12, TEXT_CODES),
	liberation('Times New Roman', 'LiberationSerif-BoldItalic.ttf', 'Bold Italic', 0x12, TEXT_CODES),
	liberation('Courier New', 'LiberationMono-Regular.ttf', 'Regular', 0x31, MONO_CODES),
	liberation('Courier New', 'LiberationMono-Bold.ttf', 'Bold', 0x31, MONO_CODES),
	liberation('Courier New', 'LiberationMono-Italic.ttf', 'Italic', 0x31, MONO_CODES),
	liberation('Courier New', 'LiberationMono-BoldItalic.ttf', 'Bold Italic', 0x31, MONO_CODES),
	// Wine Tahoma keeps its embedded 8 to 16 ppem bitmap strikes
	subset(ttf(join(WINE, 'tahoma.ttf')), TEXT_CODES, styleMeta('Tahoma', 'Regular', 0x22)),
	subset(ttf(join(WINE, 'tahomabd.ttf')), TEXT_CODES, styleMeta('Tahoma', 'Bold', 0x22)),
];

console.log('xp group');
// Lucida Console face metrics (upem 2048, win 1616/432, advance 1234) are the
// published values of the Windows font; the glyphs are DejaVu Sans Mono
const lucidaMetrics = { winAscent: 1616, winDescent: 432, hheaAscender: 1616, hheaDescender: -432, hheaLineGap: 0, avgCharWidth: 1234, maxAdvance: 1234 };
const xp = [
	subset(ttf(join(extraDir, 'FiraSans-Regular.ttf')), TEXT_CODES, styleMeta('Trebuchet MS', 'Regular', 0x22)),
	subset(ttf(join(extraDir, 'FiraSans-Bold.ttf')), TEXT_CODES, styleMeta('Trebuchet MS', 'Bold', 0x22)),
	subset(ttf(join(extraDir, 'FiraSans-Italic.ttf')), TEXT_CODES, styleMeta('Trebuchet MS', 'Italic', 0x22)),
	subset(ttf(join(extraDir, 'LibreFranklin-Medium.ttf')), TEXT_CODES, styleMeta('Franklin Gothic Medium', 'Regular', 0x22, { weight: 400 })),
	subset(ttf(join(extraDir, 'LibreFranklin-MediumItalic.ttf')), TEXT_CODES, styleMeta('Franklin Gothic Medium', 'Italic', 0x22, { weight: 400 })),
	subset(ttf(join(DEJAVU, 'DejaVuSansMono.ttf')), MONO_CODES, styleMeta('Lucida Console', 'Regular', 0x31, { advanceOverride: 1234, metrics: lucidaMetrics }), {
		path: join(DEJAVU, 'DejaVuSansMono.ttf'),
		sizes: [11, 13, 16],
	}),
];

console.log('modern group');
// Selawik is Microsoft's metric-compatible Segoe UI fallback; hhea and the
// average width are set to Segoe UI's published values for line gap and
// dialog base units
const segoeMetrics = { hheaAscender: 2210, hheaDescender: -514, hheaLineGap: 0, avgCharWidth: 1077 };
const modern = [
	subset(ttf(join(extraDir, 'selawk.ttf')), TEXT_CODES, styleMeta('Segoe UI', 'Regular', 0x22, { metrics: segoeMetrics })),
	subset(ttf(join(extraDir, 'selawkb.ttf')), TEXT_CODES, styleMeta('Segoe UI', 'Bold', 0x22, { metrics: segoeMetrics })),
	subset(ttf(join(extraDir, 'selawksb.ttf')), TEXT_CODES, styleMeta('Segoe UI', 'Semibold', 0x22, { weight: 600, metrics: segoeMetrics })),
	subset(ttf(join(extraDir, 'selawkl.ttf')), TEXT_CODES, styleMeta('Segoe UI', 'Light', 0x22, { weight: 300, metrics: segoeMetrics })),
	subset(symbola, [0x20, ...SYMBOL_UI_CODES], styleMeta('Segoe UI Symbol', 'Regular', 0x22)),
	// Consolas advance is 1126/2048; Cascadia Mono (1200/2048) is narrowed to it
	subset(ttf(join(extraDir, 'CascadiaMono.ttf')), MONO_CODES, styleMeta('Consolas', 'Regular', 0x31, { advanceOverride: 1126, scaleX: 1126 / 1200, metrics: { avgCharWidth: 1126, maxAdvance: 1126 } })),
	subset(ttf(join(extraDir, 'Carlito-Regular.ttf')), TEXT_CODES, styleMeta('Calibri', 'Regular', 0x22)),
	subset(ttf(join(extraDir, 'Carlito-Bold.ttf')), TEXT_CODES, styleMeta('Calibri', 'Bold', 0x22)),
	subset(ttf(join(extraDir, 'Carlito-Italic.ttf')), TEXT_CODES, styleMeta('Calibri', 'Italic', 0x22)),
	subset(ttf(join(extraDir, 'Carlito-BoldItalic.ttf')), TEXT_CODES, styleMeta('Calibri', 'Bold Italic', 0x22)),
];

const GROUP_NOTES = {
	classic: 'Wine 10.0 raster fonts, Marlett, Symbol, Wingdings and Webdings (LGPL 2.1+), Symbola 2.60 dingbat fallbacks, Bochs VGA BIOS cp437 Terminal glyphs (LGPL 2.1+)',
	core: 'Liberation Sans/Serif/Mono 2.1.5 (OFL 1.1) as Arial, Times New Roman, Courier New; Wine Tahoma (LGPL 2.1+)',
	xp: 'Fira Sans (OFL 1.1) as Trebuchet MS, Libre Franklin Medium (OFL 1.1) as Franklin Gothic Medium, DejaVu Sans Mono 2.37 (Bitstream Vera license) as Lucida Console',
	modern: 'Selawik 1.01 (OFL 1.1) as Segoe UI, Symbola 2.60 as Segoe UI Symbol, Cascadia Mono 2407.24 (OFL 1.1) as Consolas, Carlito (OFL 1.1) as Calibri',
};

mkdirSync(outDir, { recursive: true });
for (const [name, faces] of Object.entries({ classic, core, xp, modern })) {
	const bytes = encodeVfnt(faces);
	const b64 = encodeBase64(bytes);
	const lines = [];
	for (let i = 0; i < b64.length; i += 4096) lines.push(`\t'${b64.slice(i, i + 4096)}'`);
	const src = `// Generated by tooling/build-font-tables.mjs. Do not edit.\n// ${GROUP_NOTES[name]}.\n// See LICENSE in this directory.\n// Faces: ${faces.map((f) => `${f.family} ${f.style}`).join(', ')}.\n\nexport const VFNT_DATA =\n${lines.join(' +\n')};\n`;
	writeFileSync(join(outDir, `${name}.ts`), src);
	console.log(`${name}: ${faces.length} faces, ${bytes.length} bytes VFNT, ${src.length} bytes module`);
}
