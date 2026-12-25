import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(`${specifier}.ts`, context);
		}
		return next(specifier, context);
	},
});

const { DirectVfs } = await import('./directVfs.ts');
const {
	checkToolboxPluginStat,
	discoverMountedStudioPlugins,
	inspectManifestStudioPlugins,
	isStrictFileStat,
	isStudioPluginFileName,
	STUDIO_BUILTIN_PLUGINS_REL_DIR,
	STUDIO_BUILTIN_STANDALONE_PLUGINS_REL_DIR,
	STUDIO_KEY_BUILTIN_PLUGINS,
	STUDIO_KEY_STANDALONE_PLUGINS,
} = await import('./robloxStudioPlugins.ts');

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'public/app-bundles/roblox-studio/manifest.json');
const ENTRY_TS_PATH = path.join(REPO_ROOT, 'tooling/vibestudio/entry.ts');
const BAKE_SCRIPT_PATH = path.join(REPO_ROOT, 'tooling/bake-studio-menu-snapshot.mjs');
const APPS_TS_PATH = path.join(REPO_ROOT, 'src/dom/apps.ts');
const WIN32_RUNNER_PATH = path.join(REPO_ROOT, 'src/dom/win32Runner.ts');

function createCaseInsensitiveBundleFs(manifest, studioRootPosix) {
	const files = new Map();
	const dirChildren = new Map([['/', new Map()]]);
	const root = studioRootPosix.replace(/\/+$/, '');

	for (const entry of manifest.files) {
		const rel = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
		const full = `${root}/${rel}`;
		const key = full.toLowerCase();
		files.set(key, { size: entry.size, data: new Uint8Array(0) });
		const parts = full.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length; i++) {
			const parent = cur || '/';
			const seg = parts[i];
			const segLower = seg.toLowerCase();
			let children = dirChildren.get(parent);
			if (!children) {
				children = new Map();
				dirChildren.set(parent, children);
			}
			if (!children.has(segLower)) children.set(segLower, seg);
			cur += '/' + segLower;
			if (i < parts.length - 1 && !dirChildren.has(cur)) {
				dirChildren.set(cur, new Map());
			}
		}
	}

	const norm = (p) => ('/' + p.replace(/\\/g, '/').split('/').filter(Boolean).join('/')).toLowerCase();

	return {
		async exists(p) {
			const k = norm(p);
			return files.has(k) || dirChildren.has(k);
		},
		async stat(p) {
			const k = norm(p);
			const f = files.get(k);
			if (f) return { isFile: true, isDirectory: false, size: f.size, mtimeMs: 0 };
			if (dirChildren.has(k)) return { isFile: false, isDirectory: true, size: 0, mtimeMs: 0 };
			throw new Error(`ENOENT: ${p}`);
		},
		async readdir(p) {
			const k = norm(p);
			const children = dirChildren.get(k);
			if (!children) throw new Error(`ENOENT: ${p}`);
			return Array.from(children.values());
		},
		async readFile() {
			return '';
		},
		async writeFile() {},
		async readFileBytes(p) {
			const f = files.get(norm(p));
			if (!f) throw new Error(`ENOENT: ${p}`);
			return f.data;
		},
		async writeFileBytes() {},
		async mkdir() {},
		async rm() {},
		async rename() {},
	};
}

test('isStudioPluginFileName matches .rbxm and .rbxmx only', () => {
	assert.equal(isStudioPluginFileName('Toolbox.rbxm'), true);
	assert.equal(isStudioPluginFileName('AssetManager.RBXM'), true);
	assert.equal(isStudioPluginFileName('Custom.rbxmx'), true);
	assert.equal(isStudioPluginFileName('Toolbox.d'), false);
	assert.equal(isStudioPluginFileName('README.md'), false);
});

test('roblox-studio chunked manifest contains all 51 BuiltInPlugins, 6 BuiltInStandalonePlugins, and RobloxStudioRibbon.xml', () => {
	assert.equal(fs.existsSync(MANIFEST_PATH), true, `Missing ${MANIFEST_PATH}`);
	const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
	const summary = inspectManifestStudioPlugins(manifest);

	assert.equal(summary.hasRibbonXml, true, 'manifest must include RobloxStudioRibbon.xml');
	assert.equal(summary.hasAppSettingsXml, true, 'manifest must include AppSettings.xml');
	assert.equal(
		summary.builtInPlugins.length,
		51,
		`expected 51 BuiltInPlugins in ${STUDIO_BUILTIN_PLUGINS_REL_DIR}, got ${summary.builtInPlugins.length}`,
	);
	assert.equal(
		summary.standalonePlugins.length,
		6,
		`expected 6 BuiltInStandalonePlugins in ${STUDIO_BUILTIN_STANDALONE_PLUGINS_REL_DIR}, got ${summary.standalonePlugins.length}`,
	);

	for (const req of STUDIO_KEY_BUILTIN_PLUGINS) {
		assert.ok(
			summary.builtInPlugins.includes(req),
			`manifest missing key BuiltInPlugin: ${req}`,
		);
	}
	for (const req of STUDIO_KEY_STANDALONE_PLUGINS) {
		assert.ok(
			summary.standalonePlugins.includes(req),
			`manifest missing key BuiltInStandalonePlugin: ${req}`,
		);
	}
});

test('DirectVfs + discoverMountedStudioPlugins find all 57 real plugins with boolean NtFsStat (isDirectory=false)', async () => {
	const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
	const studioRoot = '/home/user/.wine/drive_c/RobloxStudio';
	const memFs = createCaseInsensitiveBundleFs(manifest, studioRoot);

	const discovered = await discoverMountedStudioPlugins(memFs, studioRoot);
	assert.equal(discovered.hasRibbonXml, true);
	assert.equal(discovered.hasAppSettingsXml, true);
	assert.equal(discovered.builtInPlugins.length, 51);
	assert.equal(discovered.standalonePlugins.length, 6);

	const toolbox = discovered.builtInPlugins.find((p) => p.fileName === 'Toolbox.rbxm');
	const assetMgr = discovered.builtInPlugins.find((p) => p.fileName === 'AssetManager.rbxm');
	assert.ok(toolbox && toolbox.size > 1_000_000, 'Toolbox.rbxm must be mounted with non-zero size');
	assert.ok(assetMgr && assetMgr.size > 500_000, 'AssetManager.rbxm must be mounted with non-zero size');

	// Verify DirectVfs (FindFirstFileW backing) reports files as non-directories.
	const dvfs = new DirectVfs(memFs);
	const builtInEntries = await dvfs.list(`${studioRoot}/${STUDIO_BUILTIN_PLUGINS_REL_DIR}`);
	assert.ok(Array.isArray(builtInEntries), 'DirectVfs.list must resolve BuiltInPlugins/Optimized_Embedded_Signature');
	const rbxmFiles = builtInEntries.filter((e) => !e.isDirectory && e.name.endsWith('.rbxm'));
	assert.equal(rbxmFiles.length, 51, 'DirectVfs must report all 51 BuiltInPlugins .rbxm entries as files (not directories)');

	const standaloneEntries = await dvfs.list(`${studioRoot}/${STUDIO_BUILTIN_STANDALONE_PLUGINS_REL_DIR}`);
	assert.ok(Array.isArray(standaloneEntries));
	const saRbxmFiles = standaloneEntries.filter((e) => !e.isDirectory && e.name.endsWith('.rbxm'));
	assert.equal(saRbxmFiles.length, 6, 'DirectVfs must report all 6 BuiltInStandalonePlugins .rbxm entries as files');
});

test('discoverMountedStudioPlugins rejects broken function-valued NtFsStat (regression guard for isDirectory: () => false)', async () => {
	const brokenFs = {
		async readdir() {
			return ['Toolbox.rbxm'];
		},
		async stat() {
			// Regression: returning functions instead of booleans makes DirectVfs treat every file as a directory.
			return { size: 1509968, mtime: 0, isDirectory: () => false, isFile: () => true };
		},
	};
	const res = await discoverMountedStudioPlugins(brokenFs, '/home/user/.wine/drive_c/RobloxStudio');
	assert.equal(res.builtInPlugins.length, 0);
});

test('isStrictFileStat and checkToolboxPluginStat enforce strict boolean NtFsStat', async () => {
	assert.equal(isStrictFileStat({ isFile: true, isDirectory: false, size: 10 }), true);
	assert.equal(isStrictFileStat(null), false);
	assert.equal(isStrictFileStat(undefined), false);
	assert.equal(isStrictFileStat({ isFile: () => true, isDirectory: () => false, size: 10 }), false);
	assert.equal(isStrictFileStat({ isFile: 1, isDirectory: 0, size: 10 }), false);
	assert.equal(isStrictFileStat({ isFile: true, isDirectory: true, size: 10 }), false);
	assert.equal(isStrictFileStat({ isFile: true, isDirectory: false, size: -1 }), false);
	assert.equal(isStrictFileStat({ isFile: true, isDirectory: false }), false);

	const okRes = await checkToolboxPluginStat(
		{ async stat() { return { isFile: true, isDirectory: false, size: 1509968, mtimeMs: 0 }; } },
		'/home/user/.wine/drive_c/RobloxStudio',
	);
	assert.equal(okRes.ok, true);
	assert.equal(okRes.exists, true);
	assert.equal(okRes.error, null);

	const nullStatRes = await checkToolboxPluginStat(
		{ async stat() { return null; } },
		'/home/user/.wine/drive_c/RobloxStudio',
	);
	assert.equal(nullStatRes.ok, false);
	assert.equal(nullStatRes.exists, true);
	assert.ok(nullStatRes.error);

	const missingRes = await checkToolboxPluginStat(
		{ async stat() { throw new Error('ENOENT'); } },
		'/home/user/.wine/drive_c/RobloxStudio',
	);
	assert.equal(missingRes.ok, false);
	assert.equal(missingRes.exists, false);
	assert.equal(missingRes.error, 'ENOENT');
});

test('vibestudio entry.ts, bake-studio-menu-snapshot.mjs, and apps.ts keep BuiltInPlugins mounted with boolean NtFsStat', () => {
	const entrySrc = fs.readFileSync(ENTRY_TS_PATH, 'utf8');
	assert.match(entrySrc, /mountBundleManifest\s*\(/, 'vibestudio/entry.ts must mount the chunked Studio bundle manifest');
	assert.doesNotMatch(
		entrySrc,
		/isDirectory:\s*\(\)\s*=>/,
		'vibestudio/entry.ts must return boolean NtFsStat (not () => boolean functions)',
	);

	const bakeSrc = fs.readFileSync(BAKE_SCRIPT_PATH, 'utf8');
	assert.match(bakeSrc, /stageDirRec\(\s*['"]BuiltInPlugins['"]\s*\)/, 'bake-studio-menu-snapshot.mjs must stage BuiltInPlugins');
	assert.match(
		bakeSrc,
		/stageDirRec\(\s*['"]BuiltInStandalonePlugins['"]\s*\)/,
		'bake-studio-menu-snapshot.mjs must stage BuiltInStandalonePlugins',
	);
	assert.doesNotMatch(
		bakeSrc,
		/QT_QUICK_BACKEND:\s*['"]software['"]/,
		'bake-studio-menu-snapshot.mjs must leave QT_QUICK_BACKEND unset so QSGContext is not locked to software',
	);
	assert.match(
		bakeSrc,
		/QT_OPENGL:\s*['"]angle['"]/,
		'bake-studio-menu-snapshot.mjs must set QT_OPENGL=angle',
	);

	const appsSrc = fs.readFileSync(APPS_TS_PATH, 'utf8');
	assert.match(appsSrc, /name:\s*['"]BuiltInPlugins['"]/, 'apps.ts must include BuiltInPlugins in extraDirs');
	assert.match(
		appsSrc,
		/name:\s*['"]BuiltInStandalonePlugins['"]/,
		'apps.ts must include BuiltInStandalonePlugins in extraDirs',
	);
	assert.match(appsSrc, /name:\s*['"]RobloxStudioRibbon\.xml['"]/, 'apps.ts must include RobloxStudioRibbon.xml');

	const runnerSrc = fs.readFileSync(WIN32_RUNNER_PATH, 'utf8');
	assert.match(
		runnerSrc,
		/builtinplugins\|builtinstandaloneplugins/i,
		'win32Runner.ts menu-snapshot fast path must mount BuiltInPlugins and BuiltInStandalonePlugins',
	);
});
