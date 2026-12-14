#!/usr/bin/env node
/**
 * Windows Asset & System-File Coverage Auditor
 *
 * Scans real Windows asset and system files across:
 *   - public/icons/windows-real/
 *   - public/vibedos-boot/cursors-{nt4,win2k,xp,win7,win81,win10,win11}/
 *   - public/fonts/win/
 *   - public/electron-apps/
 *   - public/app-bundles/index.json (and every bundle entry listed in it)
 *
 * Cross-references every file against runtime readers in:
 *   - rust/crates/vibe-box/src/
 *   - rust/crates/vibe-wasm/src/
 *   - rust/crates/vibe-win/src/
 *   - src/dom/vibebox/
 *
 * Prints a per-edition coverage scorecard and writes a full JSON report to
 * /tmp/windows-file-coverage.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const OUTPUT_JSON = '/tmp/windows-file-coverage.json';

const READER_DIRS = [
	'rust/crates/vibe-box/src',
	'rust/crates/vibe-wasm/src',
	'rust/crates/vibe-win/src',
	'src/dom/vibebox',
];

const CURSOR_DIRS = [
	{ dir: 'public/vibedos-boot/cursors-nt4', era: 'nt4', edition: 'winnt4' },
	{ dir: 'public/vibedos-boot/cursors-win2k', era: 'win2k', edition: 'win2k' },
	{ dir: 'public/vibedos-boot/cursors-xp', era: 'xp', edition: 'winxp' },
	{ dir: 'public/vibedos-boot/cursors-win7', era: 'win7', edition: 'win7' },
	{ dir: 'public/vibedos-boot/cursors-win81', era: 'win81', edition: 'win81' },
	{ dir: 'public/vibedos-boot/cursors-win10', era: 'win10', edition: 'win10' },
	{ dir: 'public/vibedos-boot/cursors-win11', era: 'win11', edition: 'win11' },
];

const EDITION_ORDER = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
	'shared',
];

const VALID_EDITIONS = new Set(EDITION_ORDER);

function toPosix(p) {
	return p.split(path.sep).join('/');
}

function walkFiles(absDir) {
	const results = [];
	if (!fs.existsSync(absDir)) return results;
	const stack = [absDir];
	while (stack.length > 0) {
		const current = stack.pop();
		const entries = fs.readdirSync(current, { withFileTypes: true });
		for (const entry of entries) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) {
				stack.push(full);
			} else if (entry.isFile()) {
				results.push(full);
			}
		}
	}
	results.sort();
	return results;
}

function stripComments(source, ext) {
	const lines = source.split('\n');
	const out = [];
	let inBlock = false;
	for (let line of lines) {
		if (ext === '.rs' || ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.mjs' || ext === '.css') {
			let result = '';
			let i = 0;
			let inStr = null;
			while (i < line.length) {
				const ch = line[i];
				const next = line[i + 1];
				if (inBlock) {
					if (ch === '*' && next === '/') {
						inBlock = false;
						i += 2;
					} else {
						i += 1;
					}
					continue;
				}
				if (inStr) {
					result += ch;
					if (ch === '\\' && i + 1 < line.length) {
						result += next;
						i += 2;
						continue;
					}
					if (ch === inStr) inStr = null;
					i += 1;
					continue;
				}
				if (ch === '/' && next === '/') {
					break;
				}
				if (ch === '/' && next === '*') {
					inBlock = true;
					i += 2;
					continue;
				}
				if (ch === '"' || ch === "'" || ch === '`') {
					inStr = ch;
				}
				result += ch;
				i += 1;
			}
			out.push(result);
		} else {
			out.push(line);
		}
	}
	return out.join('\n');
}

function loadReaderSources() {
	const readers = [];
	for (const relDir of READER_DIRS) {
		const absDir = path.join(REPO_ROOT, relDir);
		for (const absPath of walkFiles(absDir)) {
			const relPath = toPosix(path.relative(REPO_ROOT, absPath));
			const ext = path.extname(absPath).toLowerCase();
			if (!['.rs', '.ts', '.tsx', '.js', '.mjs', '.css'].includes(ext)) continue;
			if (relPath.includes('.test.') || relPath.endsWith('_test.rs')) continue;
			const raw = fs.readFileSync(absPath, 'utf8');
			// Exclude top-level Rust #[cfg(test)] mod tests { ... } tails so unit tests do not count as OS readers
			let codeRaw = raw;
			if (ext === '.rs') {
				const m = raw.match(/\n#\[cfg\(test\)\]\s*\n\s*(?:pub\s+)?mod\s+[A-Za-z0-9_]+/);
				if (m && typeof m.index === 'number') {
					codeRaw = raw.slice(0, m.index);
				}
			}
			const code = stripComments(codeRaw, ext);
			readers.push({ relPath, ext, raw: codeRaw, code });
		}
	}
	return readers;
}

function extractStringLiterals(text) {
	const set = new Set();
	const re = /"([^"\\\n]+)"|'([^'\\\n]+)'/g;
	let m;
	while ((m = re.exec(text)) !== null) {
		set.add(m[1] ?? m[2]);
	}
	return set;
}

function extractPeRsrcLoaderKnowledge(readers) {
	const peReader = readers.find((r) => r.relPath === 'rust/crates/vibe-box/src/pe_rsrc_loader.rs');
	const info = {
		relPath: peReader ? peReader.relPath : null,
		editionIcons: new Set(),
		editionDynamicPng16: false,
		editionDynamicPng32: false,
		editionDynamicPngAny: false,
		commonIcons: new Set(),
		wallpapers: new Set(),
		banners: new Set(),
		win7Aero: new Set(),
		cplExact: new Set(),
		cplDynamicSuffix16: false,
		cplDynamicSuffix32: false,
		cplDynamicSuffix48: false,
	};
	if (!peReader) return info;

	const code = peReader.code;

	// Locate load_uncached body
	const startIdx = code.indexOf('fn load_uncached');
	const endIdx = code.indexOf('\n}\n', startIdx);
	const body = startIdx !== -1 ? code.slice(startIdx, endIdx !== -1 ? endIdx : code.length) : code;

	// Wallpapers
	for (const m of body.matchAll(/Some\("([^"]+\.(?:jpg|png))"\)/g)) {
		const name = m[1];
		if (name.includes('about-banner')) {
			info.banners.add(name);
		} else if (name.includes('bliss') || name.includes('img0')) {
			info.wallpapers.add(name);
		}
	}

	// load_common("...")
	for (const m of body.matchAll(/load_common\("([^"]+)"\)/g)) {
		info.commonIcons.add(m[1]);
	}

	// aero.join("...")
	for (const m of body.matchAll(/aero\.join\("([^"]+)"\)/g)) {
		info.win7Aero.add(m[1]);
	}

	// load_cpl(&[ ... ])
	for (const m of body.matchAll(/load_cpl\(\s*&\[([\s\S]*?)\]\s*\)/g)) {
		for (const lit of extractStringLiterals(m[1])) {
			if (lit.endsWith('.png')) info.cplExact.add(lit);
		}
	}

	// Dynamic ed_dir scan into pack.icons_16 / pack.icons_32
	if (body.includes('pack.icons_16.insert') && body.includes('strip_suffix("-16.png")')) {
		info.editionDynamicPng16 = true;
	}
	if (body.includes('pack.icons_32.insert') && body.includes('strip_suffix("-32.png")')) {
		info.editionDynamicPng32 = true;
	}
	if (body.includes('pack.icons_32.insert') && body.includes('strip_suffix(".png")')) {
		info.editionDynamicPngAny = true;
	}

	// Dynamic strip_suffix in cpl_dirs loop
	if (body.includes('pack.cpl_icons_16.insert') && body.includes('strip_suffix("-16.png")')) {
		info.cplDynamicSuffix16 = true;
	}
	if (body.includes('strip_suffix("-32.png")')) {
		info.cplDynamicSuffix32 = true;
	}
	if (body.includes('pack.cpl_icons_48.insert') && body.includes('strip_suffix("-48.png")')) {
		info.cplDynamicSuffix48 = true;
	}

	// load_from / load_from_any / load_drive_icon
	for (const m of body.matchAll(/load_from\("([^"]+\.png)"\)/g)) {
		info.editionIcons.add(m[1]);
	}
	for (const m of body.matchAll(/load_from_any\(\s*&\[([\s\S]*?)\]\s*\)/g)) {
		for (const lit of extractStringLiterals(m[1])) {
			if (lit.endsWith('.png')) info.editionIcons.add(lit);
		}
	}
	for (const m of body.matchAll(/load_drive_icon\(\s*&\[([\s\S]*?)\]\s*,\s*(Some\("([^"]+\.png)"\)|None)\s*\)/g)) {
		for (const lit of extractStringLiterals(m[1])) {
			if (lit.endsWith('.png')) info.editionIcons.add(lit);
		}
		if (m[3]) info.editionIcons.add(m[3]);
	}

	return info;
}

function extractVibeNativeWinSessionKnowledge(readers) {
	const tsReader = readers.find((r) => r.relPath === 'src/dom/vibebox/vibeNativeWinSession.ts');
	const info = {
		relPath: tsReader ? tsReader.relPath : null,
		editionIconsAll: new Set(),
		editionIconsSpecific: new Map(), // edition -> Set<filename>
		editionManifestSlugs: new Set(),
		cplManifestSlugs: new Set(),
		commonIcons: new Set(),
		wallpapers: new Set(),
		banners: new Set(),
		win7Aero: new Set(),
		fonts: new Set(),
		directUrls: new Set(),
	};
	if (!tsReader) return info;

	const code = tsReader.code;

	// Direct /icons/windows-real/..., /fonts/win/..., /electron-apps/... URLs
	for (const m of code.matchAll(/['"](\/(?:icons\/windows-real|fonts\/win|electron-apps)\/[^'"]+)['"]/g)) {
		const url = m[1];
		info.directUrls.add(url);
		if (url.startsWith('/icons/windows-real/wallpapers/')) {
			info.wallpapers.add(path.posix.basename(url));
		} else if (url.startsWith('/icons/windows-real/banners/')) {
			info.banners.add(path.posix.basename(url));
		} else if (url.startsWith('/icons/windows-real/win7-aero/')) {
			info.win7Aero.add(path.posix.basename(url));
		} else if (url.startsWith('/icons/windows-real/common/')) {
			info.commonIcons.add(path.posix.basename(url));
		} else if (url.startsWith('/fonts/win/')) {
			info.fonts.add(path.posix.basename(url));
		}
	}

	// standard('base') -> base.png and base-32.png across all editions
	for (const m of code.matchAll(/standard\(\s*'([^']+)'(?:\s*,\s*'([^']+)')?\s*\)/g)) {
		const base = m[1];
		const classicBase = m[2] ?? base;
		info.editionIconsAll.add(`${base}.png`);
		info.editionIconsAll.add(`${classicBase}-32.png`);
	}

	// small('base') -> base-16.png and classicBase-16.png across all editions
	for (const m of code.matchAll(/\bsmall\(\s*'([^']+)'(?:\s*,\s*'([^']+)')?\s*\)/g)) {
		const base = m[1];
		const classicBase = m[2] ?? base;
		info.editionIconsAll.add(`${base}-16.png`);
		info.editionIconsAll.add(`${classicBase}-16.png`);
	}

	// Dynamic edition/CPL manifest readers (sources.json / categories.json)
	const edManifestMatch = code.match(/EDITION_SOURCES_MANIFEST_SLUGS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
	if (edManifestMatch && code.includes('/icons/windows-real/${slug}/sources.json')) {
		for (const lit of extractStringLiterals(edManifestMatch[1])) {
			info.editionManifestSlugs.add(lit);
		}
	}
	const cplManifestMatch = code.match(/CPL_SOURCES_MANIFEST_SLUGS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
	if (cplManifestMatch && code.includes('/icons/windows-real/cpl/${slug}/sources.json')) {
		for (const lit of extractStringLiterals(cplManifestMatch[1])) {
			info.cplManifestSlugs.add(lit);
		}
	}

	// p(slug, 'file.png') -> across all editions
	for (const m of code.matchAll(/\bp\(\s*slug\s*,\s*'([^']+\.png)'\s*\)/g)) {
		info.editionIconsAll.add(m[1]);
	}

	// p('win31', 'file.png') or p('common', 'file.png')
	for (const m of code.matchAll(/\bp\(\s*'([^']+)'\s*,\s*'([^']+\.png)'\s*\)/g)) {
		const dir = m[1];
		const file = m[2];
		if (dir === 'common') {
			info.commonIcons.add(file);
		} else {
			if (!info.editionIconsSpecific.has(dir)) info.editionIconsSpecific.set(dir, new Set());
			info.editionIconsSpecific.get(dir).add(file);
		}
	}

	return info;
}

function extractNativeEngineFontKnowledge(readers) {
	const engReader = readers.find((r) => r.relPath === 'rust/crates/vibe-box/src/native_win_engine.rs');
	const fonts = new Set();
	if (!engReader) return { relPath: null, fonts };
	for (const m of engReader.code.matchAll(/wf\.join\("([^"]+\.ttf)"\)/g)) {
		fonts.add(m[1]);
	}
	return { relPath: engReader.relPath, fonts };
}

function extractSystemDialogsKnowledge(readers) {
	const dlgReader = readers.find((r) => r.relPath === 'rust/crates/vibe-box/src/system_dialogs_render.rs');
	const wallpapersAndThumbs = new Set();
	if (!dlgReader) return { relPath: null, wallpapersAndThumbs };
	const idx = dlgReader.code.indexOf('fn cached_wallpaper_thumbnail');
	if (idx !== -1) {
		const slice = dlgReader.code.slice(idx, idx + 1500);
		for (const lit of extractStringLiterals(slice)) {
			if (lit.endsWith('.jpg') || lit.endsWith('.png')) {
				wallpapersAndThumbs.add(lit);
			}
		}
	}
	return { relPath: dlgReader.relPath, wallpapersAndThumbs };
}

function extractThumbnailManifestReaders(readers) {
	const manifestReaders = [];
	for (const r of readers) {
		if (r.code.includes('thumbnails/manifest.json')) {
			manifestReaders.push(r.relPath);
		}
	}
	const manifestPaths = new Set();
	const manifestAbs = path.join(REPO_ROOT, 'public/icons/windows-real/thumbnails/manifest.json');
	if (fs.existsSync(manifestAbs)) {
		try {
			const parsed = JSON.parse(fs.readFileSync(manifestAbs, 'utf8'));
			for (const entry of Object.values(parsed.entries ?? {})) {
				for (const t of Object.values(entry?.thumbnails ?? {})) {
					if (typeof t?.path === 'string' && t.path.startsWith('/')) {
						manifestPaths.add(`public${t.path}`);
					}
				}
			}
		} catch {
			// ignore malformed json
		}
	}
	return { manifestReaders, manifestPaths };
}

function extractCursorReaders(readers) {
	const cursorJsonReaders = [];
	const cursorFilesJsonReaders = [];
	for (const r of readers) {
		if (r.code.includes('cursors.json')) {
			cursorJsonReaders.push(r.relPath);
			if (r.code.includes('files.json')) {
				cursorFilesJsonReaders.push(r.relPath);
			}
		}
	}
	return { cursorJsonReaders, cursorFilesJsonReaders };
}

function editionFromBannerOrWallpaper(filename) {
	if (filename.startsWith('winxp-')) return 'winxp';
	if (filename.startsWith('win7-')) return 'win7';
	if (filename.startsWith('win81-')) return 'win81';
	if (filename.startsWith('win10-')) return 'win10';
	if (filename.startsWith('win11-')) return 'win11';
	return 'shared';
}

function editionFromBundleKey(key) {
	const atIdx = key.indexOf('@');
	if (atIdx !== -1) {
		const tag = key.slice(atIdx + 1).toLowerCase();
		if (tag.startsWith('win95')) return 'win95';
		if (tag.startsWith('win98')) return 'win98';
		if (tag.startsWith('winme')) return 'winme';
		if (tag.startsWith('winnt4')) return 'winnt4';
		if (tag.startsWith('win2k')) return 'win2k';
		if (tag.startsWith('winxp')) return 'winxp';
		if (tag.startsWith('win7')) return 'win7';
		if (tag.startsWith('win81')) return 'win81';
		if (tag.startsWith('win10')) return 'win10';
		if (tag.startsWith('win11')) return 'win11';
		return 'shared';
	}
	if (key.startsWith('win95-')) return 'win95';
	if (key.startsWith('win98-')) return 'win98';
	if (key.startsWith('winme-')) return 'winme';
	if (key.startsWith('winnt4-')) return 'winnt4';
	if (key.startsWith('win2k-')) return 'win2k';
	if (key.startsWith('winxp-')) return 'winxp';
	if (key.startsWith('win7-')) return 'win7';
	if (key.startsWith('win81-')) return 'win81';
	if (key.startsWith('win10-')) return 'win10';
	if (key.startsWith('win11-')) return 'win11';
	return 'shared';
}

function collectAllAssets() {
	const assets = [];

	// 1. public/icons/windows-real/
	const realRoot = path.join(REPO_ROOT, 'public/icons/windows-real');
	for (const absPath of walkFiles(realRoot)) {
		const relPath = toPosix(path.relative(REPO_ROOT, absPath));
		const subPath = toPosix(path.relative(realRoot, absPath));
		const parts = subPath.split('/');
		const filename = parts[parts.length - 1];
		const size = fs.statSync(absPath).size;

		let edition = 'shared';
		let group = 'windows-real';
		let missingCategory = 'start-menu/desktop';
		let missingReason = 'Edition shell/start-menu/desktop icon not loaded by pe_rsrc_loader or vibeNativeWinSession';

		if (parts.length === 1) {
			edition = 'shared';
			group = 'windows-real/root';
			missingCategory = 'metadata/manifest';
			missingReason = 'Asset provenance manifest not read by runtime OS';
		} else if (VALID_EDITIONS.has(parts[0]) && parts[0] !== 'shared') {
			edition = parts[0];
			group = `windows-real/${edition}`;
			if (filename.endsWith('-16.png')) {
				missingCategory = 'start-menu/desktop';
				missingReason = 'Small 16x16 icon variant (titlebar, Start Menu list, Explorer details view) not loaded; only 32x32 or canonical icon is loaded';
			} else if (filename.includes('control-panel') || filename.includes('display') || filename.includes('mouse') || filename.includes('keyboard') || filename.includes('sounds') || filename.includes('date-time') || filename.includes('regional') || filename.includes('printers') || filename.includes('fonts') || filename.includes('modems') || filename.includes('add-remove')) {
				missingCategory = 'preferences/cpl';
				missingReason = 'Control Panel or preferences applet icon in edition folder not wired to preferences UI';
			} else {
				missingCategory = 'start-menu/desktop';
				missingReason = 'Edition app/accessory/shell icon not referenced in Start Menu, Program Manager, or desktop icon loader';
			}
		} else if (parts[0] === 'win7-aero') {
			edition = 'win7';
			group = 'windows-real/win7-aero';
			missingCategory = 'theme/msstyles';
			missingReason = 'Win7 Aero theme sprite (inactive/pressed/restore caption button state) not loaded by pe_rsrc_loader or DWM renderer';
		} else if (parts[0] === 'common') {
			edition = 'shared';
			group = 'windows-real/common';
			missingCategory = 'start-menu/desktop';
			missingReason = 'Common taskbar/shell icon not wired into pe_rsrc_loader or shell UI';
		} else if (parts[0] === 'banners') {
			edition = editionFromBannerOrWallpaper(filename);
			group = 'windows-real/banners';
			missingCategory = 'winver/banners';
			missingReason = 'About Windows (winver) banner not loaded for this edition';
		} else if (parts[0] === 'wallpapers') {
			edition = editionFromBannerOrWallpaper(filename);
			group = 'windows-real/wallpapers';
			missingCategory = 'wallpapers';
			missingReason = 'Wallpaper image not loaded by desktop or Display Properties';
		} else if (parts[0] === 'cpl') {
			edition = VALID_EDITIONS.has(parts[1]) ? parts[1] : 'shared';
			group = `windows-real/cpl/${parts[1] ?? ''}`;
			missingCategory = 'preferences/cpl';
			if (filename === 'sources.json') {
				missingReason = 'Control Panel icon extraction metadata (sources.json) not read at runtime';
			} else if (filename.endsWith('-16.png')) {
				missingReason = 'Control Panel 16x16 small-icon variant not loaded (pe_rsrc_loader only scans *-32.png)';
			} else if (filename.endsWith('-48.png')) {
				missingReason = 'Control Panel 48x48 category/large icon not wired in load_cpl';
			} else {
				missingReason = 'Control Panel applet icon not loaded by preferences/CPL renderer';
			}
		} else if (parts[0] === 'thumbnails') {
			if (parts.length === 2) {
				edition = filename === 'manifest.json' ? 'shared' : editionFromBannerOrWallpaper(filename);
			} else if (VALID_EDITIONS.has(parts[1])) {
				edition = parts[1];
			} else {
				edition = 'shared';
			}
			group = 'windows-real/thumbnails';
			missingCategory = 'thumbnails';
			if (filename.endsWith('-256.jpg')) {
				missingReason = 'Display Properties wallpaper thumbnail (-256.jpg) not loaded (system_dialogs_render looks for .jpg without -256 suffix)';
			} else if (filename === 'manifest.json') {
				missingReason = 'Thumbnail cache manifest.json not read by Explorer or Display Properties';
			} else {
				missingReason = 'Pre-rendered icon thumbnail not read by Explorer, Start Menu, or Personalization preview';
			}
		}

		assets.push({
			path: relPath,
			edition,
			group,
			filename,
			subPath,
			size,
			missingCategory,
			missingReason,
		});
	}

	// 2. public/vibedos-boot/cursors-{nt4,win2k,xp,win7,win81,win10,win11}/
	for (const cdir of CURSOR_DIRS) {
		const absDir = path.join(REPO_ROOT, cdir.dir);
		if (!fs.existsSync(absDir)) continue;
		const manifestPath = path.join(absDir, 'cursors.json');
		const mappedFiles = new Set();
		if (fs.existsSync(manifestPath)) {
			try {
				const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
				for (const [name, entry] of Object.entries(parsed)) {
					const file = (entry && typeof entry === 'object' && entry.file) ? entry.file : `${name}.png`;
					mappedFiles.add(file);
				}
			} catch {
				// ignore malformed json
			}
		}
		const filesManifestPath = path.join(absDir, 'files.json');
		const variantFiles = new Set();
		if (fs.existsSync(filesManifestPath)) {
			try {
				const parsed = JSON.parse(fs.readFileSync(filesManifestPath, 'utf8'));
				for (const [name, entry] of Object.entries(parsed)) {
					const file = (entry && typeof entry === 'object' && entry.file) ? entry.file : `${name}.png`;
					variantFiles.add(file);
				}
			} catch {
				// ignore malformed json
			}
		}
		for (const absPath of walkFiles(absDir)) {
			const relPath = toPosix(path.relative(REPO_ROOT, absPath));
			const filename = path.basename(absPath);
			const size = fs.statSync(absPath).size;
			assets.push({
				path: relPath,
				edition: cdir.edition,
				group: `cursors/${cdir.era}`,
				filename,
				subPath: filename,
				cursorEra: cdir.era,
				inCursorManifest: filename === 'cursors.json' || mappedFiles.has(filename),
				inCursorFilesManifest: filename === 'files.json' || variantFiles.has(filename),
				size,
				missingCategory: 'cursors',
				missingReason: 'Alternate cursor scheme or DPI size variant (_l/_xl/inverted/classic) not mapped in cursors.json or Mouse Properties cursor scheme picker',
			});
		}
	}

	// 3. public/fonts/win/
	const fontsRoot = path.join(REPO_ROOT, 'public/fonts/win');
	for (const absPath of walkFiles(fontsRoot)) {
		const relPath = toPosix(path.relative(REPO_ROOT, absPath));
		const filename = path.basename(absPath);
		const size = fs.statSync(absPath).size;
		assets.push({
			path: relPath,
			edition: 'shared',
			group: 'fonts/win',
			filename,
			subPath: filename,
			size,
			missingCategory: 'fonts',
			missingReason: 'Windows system font not loaded by native_win_engine or vibeNativeWinSession font loader',
		});
	}

	// 4. public/electron-apps/
	const electronRoot = path.join(REPO_ROOT, 'public/electron-apps');
	for (const absPath of walkFiles(electronRoot)) {
		const relPath = toPosix(path.relative(REPO_ROOT, absPath));
		const subPath = toPosix(path.relative(electronRoot, absPath));
		const filename = path.basename(absPath);
		const size = fs.statSync(absPath).size;
		const isMeta = filename === 'LICENSE' || filename === 'SOURCE' || filename.startsWith('.');
		assets.push({
			path: relPath,
			edition: 'shared',
			group: 'electron-apps',
			filename,
			subPath,
			size,
			missingCategory: isMeta ? 'metadata/manifest' : 'electron-apps',
			missingReason: isMeta
				? 'Electron app build stamp or license metadata not read by OS runtime'
				: 'Electron app bundle/worker/payload file not referenced directly by OS runtime or electronWindowsBridge',
		});
	}

	// 5. public/app-bundles/index.json and all bundle entries in it
	const bundleIndexAbs = path.join(REPO_ROOT, 'public/app-bundles/index.json');
	if (fs.existsSync(bundleIndexAbs)) {
		const size = fs.statSync(bundleIndexAbs).size;
		assets.push({
			path: 'public/app-bundles/index.json',
			edition: 'shared',
			group: 'app-bundles',
			filename: 'index.json',
			subPath: 'index.json',
			size,
			missingCategory: 'app-catalog',
			missingReason: 'Bundle index manifest not fetched/parsed directly by runtime OS (static tables duplicate entries instead)',
		});
		try {
			const idx = JSON.parse(fs.readFileSync(bundleIndexAbs, 'utf8'));
			const bundles = idx.bundles ?? {};
			for (const [bundleKey, meta] of Object.entries(bundles)) {
				const url = typeof meta?.url === 'string' ? meta.url : '';
				const vabRel = url.startsWith('/') ? `public${url}` : `public/app-bundles/${url}`;
				const edition = editionFromBundleKey(bundleKey);
				assets.push({
					path: vabRel,
					edition,
					group: 'app-bundles/vab',
					filename: path.posix.basename(vabRel),
					subPath: bundleKey,
					bundleKey,
					size: typeof meta?.bytes === 'number' ? meta.bytes : 0,
					missingCategory: 'app-catalog',
					missingReason: `PE app bundle "${bundleKey}" in app-bundles/index.json not referenced by app_catalog_launcher or unified_catalog_ntvdm`,
				});
			}
		} catch {
			// ignore parse error
		}
	}

	return assets;
}

function auditAssets(assets, readers) {
	const peInfo = extractPeRsrcLoaderKnowledge(readers);
	const tsInfo = extractVibeNativeWinSessionKnowledge(readers);
	const fontInfo = extractNativeEngineFontKnowledge(readers);
	const dlgInfo = extractSystemDialogsKnowledge(readers);
	const thumbInfo = extractThumbnailManifestReaders(readers);
	const { cursorJsonReaders, cursorFilesJsonReaders } = extractCursorReaders(readers);

	const results = [];

	for (const asset of assets) {
		const matchedReaders = new Set();
		const urlFromPublic = asset.path.startsWith('public/') ? asset.path.slice('public'.length) : `/${asset.path}`;
		const relFromPublic = asset.path.startsWith('public/') ? asset.path.slice('public/'.length) : asset.path;

		// 1. Direct path / URL search across all reader files (comment-stripped code)
		for (const r of readers) {
			if (r.code.includes(asset.path) || r.code.includes(urlFromPublic) || r.code.includes(relFromPublic)) {
				matchedReaders.add(r.relPath);
			}
		}

		// 2. Group-specific dynamic loader checks
		if (asset.group.startsWith('windows-real/') && VALID_EDITIONS.has(asset.edition) && asset.group === `windows-real/${asset.edition}`) {
			if (peInfo.relPath) {
				if (peInfo.editionIcons.has(asset.filename)) {
					matchedReaders.add(peInfo.relPath);
				}
				if (peInfo.editionDynamicPng16 && asset.filename.endsWith('-16.png')) {
					matchedReaders.add(peInfo.relPath);
				}
				if (peInfo.editionDynamicPng32 && asset.filename.endsWith('-32.png')) {
					matchedReaders.add(peInfo.relPath);
				}
				if (peInfo.editionDynamicPngAny && asset.filename.endsWith('.png')) {
					matchedReaders.add(peInfo.relPath);
				}
			}
			if (tsInfo.relPath) {
				if (tsInfo.editionIconsAll.has(asset.filename)) {
					matchedReaders.add(tsInfo.relPath);
				}
				const specific = tsInfo.editionIconsSpecific.get(asset.edition);
				if (specific && specific.has(asset.filename)) {
					matchedReaders.add(tsInfo.relPath);
				}
				if (tsInfo.editionManifestSlugs.has(asset.edition) && (asset.filename === 'sources.json' || asset.filename.endsWith('.png'))) {
					matchedReaders.add(tsInfo.relPath);
				}
			}
		} else if (asset.group === 'windows-real/common') {
			if (peInfo.relPath && peInfo.commonIcons.has(asset.filename)) {
				matchedReaders.add(peInfo.relPath);
			}
			if (tsInfo.relPath && tsInfo.commonIcons.has(asset.filename)) {
				matchedReaders.add(tsInfo.relPath);
			}
		} else if (asset.group === 'windows-real/wallpapers') {
			if (peInfo.relPath && peInfo.wallpapers.has(asset.filename)) {
				matchedReaders.add(peInfo.relPath);
			}
			if (tsInfo.relPath && tsInfo.wallpapers.has(asset.filename)) {
				matchedReaders.add(tsInfo.relPath);
			}
			if (dlgInfo.relPath && dlgInfo.wallpapersAndThumbs.has(asset.filename)) {
				matchedReaders.add(dlgInfo.relPath);
			}
		} else if (asset.group === 'windows-real/banners') {
			if (peInfo.relPath && peInfo.banners.has(asset.filename)) {
				matchedReaders.add(peInfo.relPath);
			}
			if (tsInfo.relPath && tsInfo.banners.has(asset.filename)) {
				matchedReaders.add(tsInfo.relPath);
			}
		} else if (asset.group === 'windows-real/win7-aero') {
			if (peInfo.relPath && peInfo.win7Aero.has(asset.filename)) {
				matchedReaders.add(peInfo.relPath);
			}
			if (tsInfo.relPath && tsInfo.win7Aero.has(asset.filename)) {
				matchedReaders.add(tsInfo.relPath);
			}
		} else if (asset.group.startsWith('windows-real/cpl/')) {
			if (peInfo.relPath) {
				if (peInfo.cplDynamicSuffix16 && asset.filename.endsWith('-16.png')) {
					matchedReaders.add(peInfo.relPath);
				}
				if (peInfo.cplDynamicSuffix32 && asset.filename.endsWith('-32.png')) {
					matchedReaders.add(peInfo.relPath);
				}
				if (peInfo.cplDynamicSuffix48 && asset.filename.endsWith('-48.png')) {
					matchedReaders.add(peInfo.relPath);
				}
				if (peInfo.cplExact.has(asset.filename)) {
					matchedReaders.add(peInfo.relPath);
				}
			}
			if (tsInfo.relPath && tsInfo.cplManifestSlugs.has(asset.edition)) {
				if (
					asset.filename === 'sources.json' ||
					(asset.edition === 'winxp' && asset.filename === 'categories.json') ||
					asset.filename.endsWith('-16.png') ||
					asset.filename.endsWith('-32.png') ||
					asset.filename.endsWith('-48.png')
				) {
					matchedReaders.add(tsInfo.relPath);
				}
			}
		} else if (asset.group === 'windows-real/thumbnails') {
			// system_dialogs_render.rs checks root.join("thumbnails").join(name) for top-level wallpaper filenames only
			if (dlgInfo.relPath && !asset.subPath.slice('thumbnails/'.length).includes('/')) {
				if (dlgInfo.wallpapersAndThumbs.has(asset.filename)) {
					matchedReaders.add(dlgInfo.relPath);
				}
			}
			if (asset.filename === 'manifest.json' || thumbInfo.manifestPaths.has(asset.path)) {
				for (const tr of thumbInfo.manifestReaders) {
					matchedReaders.add(tr);
				}
			}
		} else if (asset.group.startsWith('cursors/')) {
			if (asset.inCursorManifest) {
				for (const cr of cursorJsonReaders) {
					matchedReaders.add(cr);
				}
			}
			if (asset.inCursorFilesManifest) {
				for (const cr of cursorFilesJsonReaders) {
					matchedReaders.add(cr);
				}
			}
		} else if (asset.group === 'fonts/win') {
			if (fontInfo.relPath && fontInfo.fonts.has(asset.filename)) {
				matchedReaders.add(fontInfo.relPath);
			}
			if (tsInfo.relPath && tsInfo.fonts.has(asset.filename)) {
				matchedReaders.add(tsInfo.relPath);
			}
		} else if (asset.group === 'app-bundles/vab' && asset.bundleKey) {
			const quoted = `"${asset.bundleKey}"`;
			const singleQuoted = `'${asset.bundleKey}'`;
			for (const r of readers) {
				if (r.code.includes(quoted) || r.code.includes(singleQuoted)) {
					matchedReaders.add(r.relPath);
				}
			}
		}

		const readerList = Array.from(matchedReaders).sort();
		const status = readerList.length > 0 ? 'READ' : 'UNREAD';

		results.push({
			path: asset.path,
			edition: asset.edition,
			group: asset.group,
			filename: asset.filename,
			bundleKey: asset.bundleKey ?? null,
			size: asset.size,
			status,
			readers: readerList,
			missingCategory: status === 'UNREAD' ? asset.missingCategory : null,
			missingReason: status === 'UNREAD' ? asset.missingReason : null,
		});
	}

	return results;
}

function buildReport(results, readersCount) {
	const editionMap = new Map();
	for (const ed of EDITION_ORDER) {
		editionMap.set(ed, {
			edition: ed,
			total: 0,
			read: 0,
			unread: 0,
			coveragePct: 0,
			missingCategories: {},
		});
	}

	const categoryCounts = {};
	const categoryExamples = {};
	let totalRead = 0;
	let totalUnread = 0;

	for (const item of results) {
		const bucket = editionMap.get(item.edition) ?? editionMap.get('shared');
		bucket.total += 1;
		if (item.status === 'READ') {
			bucket.read += 1;
			totalRead += 1;
		} else {
			bucket.unread += 1;
			totalUnread += 1;
			const cat = item.missingCategory || 'unknown';
			bucket.missingCategories[cat] = (bucket.missingCategories[cat] || 0) + 1;
			categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
			if (!categoryExamples[cat]) categoryExamples[cat] = [];
			if (categoryExamples[cat].length < 8) {
				categoryExamples[cat].push(item.path);
			}
		}
	}

	const perEdition = [];
	for (const ed of EDITION_ORDER) {
		const b = editionMap.get(ed);
		b.coveragePct = b.total > 0 ? Number(((b.read / b.total) * 100).toFixed(1)) : 100.0;
		perEdition.push(b);
	}

	const totalFiles = results.length;
	const overallCoveragePct = totalFiles > 0 ? Number(((totalRead / totalFiles) * 100).toFixed(1)) : 100.0;

	const unreadByCategory = Object.entries(categoryCounts)
		.sort((a, b) => b[1] - a[1])
		.map(([category, count]) => ({
			category,
			count,
			examples: categoryExamples[category] || [],
		}));

	return {
		generatedAt: new Date().toISOString(),
		repoRoot: REPO_ROOT,
		readerDirs: READER_DIRS,
		readerFilesScanned: readersCount,
		summary: {
			totalFiles,
			read: totalRead,
			unread: totalUnread,
			coveragePct: overallCoveragePct,
		},
		perEdition,
		unreadByCategory,
		files: results,
	};
}

function padRight(str, len) {
	return String(str).padEnd(len, ' ');
}

function padLeft(str, len) {
	return String(str).padStart(len, ' ');
}

function printScorecard(report) {
	console.log('Windows Asset & System-File Coverage Audit');
	console.log('==========================================');
	console.log(`Reader files scanned: ${report.readerFilesScanned}`);
	console.log(
		`Total assets: ${report.summary.totalFiles} | Read: ${report.summary.read} | Unread: ${report.summary.unread} | Coverage: ${report.summary.coveragePct.toFixed(1)}%`
	);
	console.log('');

	const headers = ['Edition', 'Total Files', 'Read', 'Unread', 'Coverage%', 'Missing Reader Categories'];
	const rows = report.perEdition.map((e) => {
		const cats = Object.entries(e.missingCategories)
			.sort((a, b) => b[1] - a[1])
			.map(([k, v]) => `${k}(${v})`)
			.join(', ');
		return [
			e.edition,
			String(e.total),
			String(e.read),
			String(e.unread),
			`${e.coveragePct.toFixed(1)}%`,
			cats || 'none',
		];
	});
	rows.push([
		'TOTAL',
		String(report.summary.totalFiles),
		String(report.summary.read),
		String(report.summary.unread),
		`${report.summary.coveragePct.toFixed(1)}%`,
		`${report.unreadByCategory.length} categories`,
	]);

	const widths = headers.map((h, i) =>
		Math.max(h.length, ...rows.map((r) => r[i].length))
	);

	const fmtRow = (cols) =>
		[
			padRight(cols[0], widths[0]),
			padLeft(cols[1], widths[1]),
			padLeft(cols[2], widths[2]),
			padLeft(cols[3], widths[3]),
			padLeft(cols[4], widths[4]),
			padRight(cols[5], widths[5]),
		].join(' | ');

	console.log(fmtRow(headers));
	console.log(widths.map((w) => '-'.repeat(w)).join('-+-'));
	for (const r of rows) {
		console.log(fmtRow(r));
	}

	console.log('');
	console.log('Top Unread Categories:');
	for (const c of report.unreadByCategory) {
		console.log(`  - ${c.category}: ${c.count} files (e.g. ${c.examples.slice(0, 3).join(', ')})`);
	}
	console.log('');
	console.log(`Full JSON report written to: ${OUTPUT_JSON}`);
}

function main() {
	const readers = loadReaderSources();
	const assets = collectAllAssets();
	const results = auditAssets(assets, readers);
	const report = buildReport(results, readers.length);
	fs.writeFileSync(OUTPUT_JSON, JSON.stringify(report, null, 2) + '\n', 'utf8');
	printScorecard(report);
}

main();
