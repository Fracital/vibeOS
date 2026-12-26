import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

const { KNOWN_VAB_OS_DEFAULTS, resolveHostLaunchTarget } = await import('./hostLaunchAppResolver.ts');
const { resolveElectronWindowsApp, resolveVabBundleApp } = await import('./electronWindowsBridge.ts');

const appsTsSource = readFileSync(resolve(repoRoot, 'src/dom/apps.ts'), 'utf8');
const rebakeSource = readFileSync(resolve(repoRoot, 'tooling/rebake-real-app-launchers.mjs'), 'utf8');
const win101Source = readFileSync(resolve(repoRoot, 'tooling/rebuild-win101-extras.mjs'), 'utf8');
const fullCatalogRust = readFileSync(resolve(repoRoot, 'rust/crates/vibe-win/src/full_app_catalog.rs'), 'utf8');
const appCatalogRust = readFileSync(resolve(repoRoot, 'rust/crates/vibe-win/src/app_catalog_launcher.rs'), 'utf8');
const bundleIndexPath = resolve(repoRoot, 'public/app-bundles/index.json');
const bundleIndex = existsSync(bundleIndexPath)
	? JSON.parse(readFileSync(bundleIndexPath, 'utf8'))
	: null;
const appsIndex = JSON.parse(
	zlib.brotliDecompressSync(readFileSync(resolve(repoRoot, 'public/catalogs/apps-index.json.br'))).toString('utf8')
);

// Extract every literal VibeosApp id registered in vibeosApplications(api) in src/dom/apps.ts.
const appsFnStart = appsTsSource.indexOf('export function vibeosApplications');
const appsFnEnd = appsTsSource.indexOf('export function registerApplications');
const appsFnBody = appsTsSource.slice(appsFnStart, appsFnEnd);
const registeredAppIds = new Set([
	...[...appsFnBody.matchAll(/^\t{2,3}id:\s*'([^']+)'/gm)].map((m) => m[1]),
	...[...appsFnBody.matchAll(/\{\s*id:\s*'(vapp-[^']+)'/g)].map((m) => m[1]),
]);

const catalogPkgIds = new Set(Object.values(appsIndex.apps).map((entry) => entry.appId));

function resolvesInAppsTs(appId) {
	if (registeredAppIds.has(appId)) {
		return { ok: true, mode: 'direct', target: appId };
	}
	const resolved = resolveHostLaunchTarget(appId);
	if (!resolved) {
		return { ok: false, reason: 'unresolved' };
	}
	if (resolved.kind === 'alias') {
		if (!registeredAppIds.has(resolved.appId)) {
			return { ok: false, reason: `alias target ${resolved.appId} not registered in vibeosApplications` };
		}
		return { ok: true, mode: 'alias', target: resolved.appId };
	}
	if (!catalogPkgIds.has(resolved.pkgId)) {
		return { ok: false, reason: `vapp pkgId ${resolved.pkgId} missing from apps-index.json.br` };
	}
	if (!resolved.versionId || !resolved.osId) {
		return { ok: false, reason: `vapp pkgId ${resolved.pkgId} missing default osId/versionId` };
	}
	return { ok: true, mode: 'vapp', target: `vapp-${resolved.pkgId}@${resolved.versionId}` };
}

test('100% of appIds emitted by rebuild-win101-extras.mjs and rebake-real-app-launchers.mjs resolve in src/dom/apps.ts', () => {
	const rebakeIds = [...new Set([...rebakeSource.matchAll(/\[\/[^,]+,\s*'([^']+)'\]/g)].map((m) => m[1]))];
	const win101Ids = [...new Set([...win101Source.matchAll(/win16App\([^,]+,\s*'([^']+)'\)/g)].map((m) => m[1]))];
	const allGuestIds = [...new Set([...rebakeIds, ...win101Ids])].sort();

	assert.ok(allGuestIds.length >= 75, `expected at least 75 unique guest launcher appIds, got ${allGuestIds.length}`);

	const failures = [];
	for (const id of allGuestIds) {
		const res = resolvesInAppsTs(id);
		if (!res.ok) {
			failures.push(`${id}: ${res.reason}`);
		}
	}
	assert.deepEqual(failures, [], `Unresolved guest launcher appIds:\n${failures.join('\n')}`);
});

test('no impersonating guest launcher mappings for GIMP, BOWEP, or K-Meleon', () => {
	assert.match(rebakeSource, /\[\/gimp\/i,\s*'vapp-gimp'\]/);
	assert.match(rebakeSource, /\[\/bowep\|entertainment pack\/i,\s*'vapp-bowep'\]/);
	assert.match(rebakeSource, /\[\/k-\?meleon\|kmeleon\/i,\s*'vapp-kmforwin2k'\]/);
	assert.match(win101Source, /win16App\('MEDIA\/GIMP\.EXE',\s*'vapp-gimp'\)/);
	assert.match(win101Source, /win16App\('GAMES\/BOWEP\.EXE',\s*'vapp-bowep'\)/);
	assert.match(win101Source, /win16App\('INTERNET\/KMELEON\.EXE',\s*'vapp-kmforwin2k'\)/);
});

test('vapp-blender and vapp-movie-maker resolve to their exact pre-baked .vab bundles', () => {
	const blender = resolveHostLaunchTarget('vapp-blender');
	assert.ok(blender && blender.kind === 'vapp');
	assert.equal(blender.pkgId, 'blender');
	assert.equal(blender.osId, 'win2k');
	assert.equal(blender.versionId, 'win2k-1.60');
	if (bundleIndex) {
		assert.ok(bundleIndex.bundles['vapp-blender@win2k-1.60']);
	}

	const movieMaker = resolveHostLaunchTarget('vapp-movie-maker');
	assert.ok(movieMaker && movieMaker.kind === 'vapp');
	assert.equal(movieMaker.pkgId, 'movie-maker');
	assert.equal(movieMaker.osId, 'winxp');
	assert.equal(movieMaker.versionId, 'winxp');
	if (bundleIndex) {
		assert.ok(bundleIndex.bundles['vapp-movie-maker@winxp']);
	}
});

test('100% of vibe-win full_app_catalog.rs and app_catalog_launcher.rs host/bundle tokens resolve', () => {
	const fullHostTokens = [...new Set([...fullCatalogRust.matchAll(/host_bundle_id:\s*Some\("([^"]+)"\)/g)].map((m) => m[1]))];
	const peBundleTokens = [...new Set([...appCatalogRust.matchAll(/pe_bundle_id:\s*Some\("([^"]+)"\)/g)].map((m) => m[1]))];
	const allRustTokens = [...new Set([...fullHostTokens, ...peBundleTokens])].sort();

	assert.ok(allRustTokens.length >= 80, `expected at least 80 Rust catalog tokens, got ${allRustTokens.length}`);

	const appFailures = [];
	const bridgeFailures = [];
	for (const token of allRustTokens) {
		const appRes = resolvesInAppsTs(token);
		if (!appRes.ok) {
			appFailures.push(`${token}: ${appRes.reason}`);
		}
		const bridgeSpec =
			resolveElectronWindowsApp(token) ??
			resolveVabBundleApp(token) ??
			resolveVabBundleApp(`vapp-${token}`);
		if (!bridgeSpec) {
			bridgeFailures.push(token);
		}
	}
	assert.deepEqual(appFailures, [], `Rust catalog tokens failing in apps.ts:\n${appFailures.join('\n')}`);
	assert.deepEqual(bridgeFailures, [], `Rust catalog tokens failing in electronWindowsBridge:\n${bridgeFailures.join('\n')}`);
});

test('100% of public/app-bundles/index.json entries resolve in apps.ts with matching bundle version defaults', (t) => {
	if (!bundleIndex) {
		t.skip('public/app-bundles/index.json is gitignored and absent in this worktree');
		return;
	}
	const allBundles = Object.keys(bundleIndex.bundles).sort();
	assert.ok(allBundles.length >= 100, `expected >= 100 bundles in index.json, got ${allBundles.length}`);

	const failures = [];
	for (const key of allBundles) {
		const res = resolvesInAppsTs(key);
		if (!res.ok) {
			failures.push(`${key}: ${res.reason}`);
		}
		if (key.startsWith('vapp-')) {
			const [stem, ver] = key.slice('vapp-'.length).split('@');
			const def = KNOWN_VAB_OS_DEFAULTS[stem];
			if (!def || def.versionId !== ver) {
				failures.push(`${key}: KNOWN_VAB_OS_DEFAULTS[${stem}] version mismatch (${def?.versionId ?? 'missing'} !== ${ver})`);
			}
		}
	}
	assert.deepEqual(failures, [], `Bundle index resolution failures:\n${failures.join('\n')}`);
});

test('short/unprefixed/exe guest aliases resolve cleanly to real apps and NT-kernel bundles', () => {
	const shortAliases = [
		['claude', 'claude'],
		['antigravity', 'antigravity'],
		['vscode', 'vscode'],
		['code.exe', 'vscode'],
		['cursor', 'cursor'],
		['opencode', 'opencode'],
		['vesktop', 'vesktop'],
		['prism', 'game-minecraft-launcher'],
		['prism-launcher', 'game-minecraft-launcher'],
		['msedge', 'msedge'],
		['edge', 'msedge'],
		['iexplore', 'browser'],
		['doom', 'game-doom-win32'],
		['doom.exe', 'game-doom-win32'],
		['winmine', 'win2k-winmine'],
		['sol', 'win2k-sol'],
		['freecell', 'win2k-freecell'],
		['mshearts', 'winxp-mshearts'],
		['spider', 'winxp-spider'],
		['pinball', 'winxp-pinball'],
		['mplay32', 'winxp-mplay32'],
		['mspaint', 'winxp-mspaint'],
		['notepad', 'win2k-notepad'],
		['calc', 'win2k-calc'],
		['wordpad', 'winxp-wordpad'],
		['charmap', 'winxp-charmap'],
		['dxdiag', 'winxp-dxdiag'],
		['regedit', 'win2k-regedit'],
		['taskmgr', 'win2k-taskmgr'],
		['cmd', 'winxp-cmd'],
		['clipbrd', 'winxp-clipbrd'],
		['sndvol32', 'winxp-sndvol32'],
		['winver', 'winxp-winver'],
		['control.exe', 'settings'],
		['win2k-calc@winxp', 'win2k-calc'],
		['win11-powershell@win11', 'win11-powershell'],
		['vapp-win2k-calc@winxp', 'win2k-calc'],
		['audacity', 'vapp-audacity@win2k'],
		['blender', 'vapp-blender@win2k-1.60'],
		['inkscape', 'vapp-inkscape@win2k'],
		['gimp', 'vapp-gimp@win2k-2.0'],
		['milkytracker', 'vapp-milkytracker@win2k'],
		['winamp', 'vapp-winamp@win2k'],
		['winzip', 'vapp-winzip@win2k'],
		['winrar', 'vapp-winrar@win7'],
		['cinebench', 'vapp-cinebench@win2k-2000'],
		['3dmark', 'vapp-madonion@win2k'],
		['superpi', 'vapp-superpi@win95'],
		['foxit', 'vapp-foxit@win7'],
		['everything', 'vapp-everything@win7'],
		['devcpp', 'vapp-dev-cpp@win2k'],
		['fasm', 'vapp-fasm@win95-17332'],
		['idafree', 'vapp-idafree@win2k'],
		['notepadpp', 'vapp-notepadpp@win2k'],
		['jasspa', 'vapp-jasspa@win2k'],
		['vfp', 'vapp-vfp@winnt351'],
		['kmeleon', 'vapp-kmforwin2k@win2k'],
		['lynx', 'vapp-lynx@win2k'],
		['msimn', 'vapp-outlook-express@win2k'],
		['msmsgs', 'vapp-messenger@winme'],
		['cchat', 'vapp-microsoft-chat@win98'],
		['netmeet', 'vapp-netmeeting@win2k'],
		['fpxpress', 'vapp-frontpage-express@win95'],
		['atomicwb', 'vapp-atomicweb@win2k'],
		['atomicft', 'vapp-atomicftp@win2k'],
		['moviemk', 'vapp-movie-maker@winxp'],
		['cavestory', 'vapp-cavestory@win2k'],
		['freeciv', 'vapp-freeciv@win2k-2.1.11'],
		['hover', 'vapp-hover@win95'],
		['skifree', 'vapp-skifree@win32-freeware'],
		['nethack', 'vapp-nethack@win2k'],
		['bowep', 'vapp-bowep@win30'],
	];

	for (const [input, expected] of shortAliases) {
		const res = resolvesInAppsTs(input);
		assert.equal(res.ok, true, `${input} failed to resolve: ${res.reason}`);
		assert.equal(res.target, expected, `${input} resolved to ${res.target}, expected ${expected}`);
	}
});

test('suite-qualified display names resolve cleanly without Unknown in-VM app id errors', () => {
	const suiteAliases = [
		['Claude AI Assistant (vibeOS Suite)', 'claude'],
		['Claude AI Assistant (vibeOS Suite)\0', 'claude'],
		['Claude AI Assistant (vibeDOS Suite)', 'claude'],
		['Claude AI (vibeOS Suite)', 'claude'],
		['Claude Assistant (vibeOS Suite)', 'claude'],
		['Claude (vibeOS Suite)', 'claude'],
		['Visual Studio Code (vibeOS Suite)', 'vscode'],
		['Visual Studio Code (vibeOS Suite)\0', 'vscode'],
		['Visual Studio Code (vibeDOS Suite)', 'vscode'],
		['VS Code (vibeOS Suite)', 'vscode'],
		['Antigravity (vibeOS Suite)', 'antigravity'],
		['Antigravity 2.0 (vibeOS Suite)', 'antigravity'],
		['Antigravity Agentic Workspace (vibeOS Suite)', 'antigravity'],
		['OpenCode (vibeOS Suite)', 'opencode'],
		['Open Code (vibeOS Suite)', 'opencode'],
		['OpenCode AI Coding Agent (vibeOS Suite)', 'opencode'],
		['Cursor (vibeOS Suite)', 'cursor'],
		['Cursor AI (vibeOS Suite)', 'cursor'],
		['Cursor AI Code Editor (vibeOS Suite)', 'cursor'],
		['Discord (vibeOS Suite)', 'vesktop'],
		['Vesktop (vibeOS Suite)', 'vesktop'],
		['Vesktop Discord Client (vibeOS Suite)', 'vesktop'],
		['Supermium (vibeOS Suite)', 'supermium'],
		['Supermium Web Browser (vibeOS Suite)', 'supermium'],
		['Microsoft Edge (Legacy) (vibeOS Suite)', 'msedge'],
		['Microsoft Edge (vibeOS Suite)', 'msedge'],
		['Prism Launcher (vibeOS Suite)', 'game-minecraft-launcher'],
		['Minecraft Launcher (vibeOS Suite)', 'game-minecraft-launcher'],
		['Roblox (vibeOS Suite)', 'roblox-player'],
		['Roblox Player (vibeOS Suite)', 'roblox-player'],
		['Roblox Studio (vibeOS Suite)', 'roblox-studio'],
	];

	for (const [input, expected] of suiteAliases) {
		assert.deepEqual(
			resolveHostLaunchTarget(input),
			{ kind: 'alias', appId: expected },
			`${input} should resolve to ${expected}`
		);
		const res = resolvesInAppsTs(input);
		assert.equal(res.ok, true, `${input} failed in apps.ts: ${res.reason}`);
		assert.equal(res.target, expected, `${input} resolved to ${res.target}, expected ${expected}`);
	}

	assert.equal(resolveElectronWindowsApp('Claude AI Assistant (vibeOS Suite)')?.id, 'claude');
	assert.equal(resolveElectronWindowsApp('Claude AI (vibeOS Suite)')?.id, 'claude');
	assert.equal(resolveElectronWindowsApp('Claude Assistant (vibeOS Suite)')?.id, 'claude');
	assert.equal(resolveElectronWindowsApp('VS Code (vibeOS Suite)')?.id, 'vscode');
	assert.equal(resolveElectronWindowsApp('Antigravity 2.0 (vibeOS Suite)')?.id, 'antigravity');
	assert.equal(resolveElectronWindowsApp('OpenCode AI Coding Agent (vibeOS Suite)')?.id, 'opencode');
	assert.equal(resolveElectronWindowsApp('Cursor AI Code Editor (vibeOS Suite)')?.id, 'cursor');
	assert.equal(resolveElectronWindowsApp('Discord (vibeOS Suite)')?.id, 'vesktop');

	const madonion = resolveHostLaunchTarget('MadOnion 3DMark');
	assert.equal(madonion?.kind, 'vapp');
	assert.equal(madonion?.appId, 'vapp-madonion');
	const madonionSuite = resolveHostLaunchTarget('MadOnion 3DMark (vibeOS Suite)');
	assert.equal(madonionSuite?.kind, 'vapp');
	assert.equal(madonionSuite?.appId, 'vapp-madonion');
	const mark = resolveHostLaunchTarget('3dmark');
	assert.equal(mark?.kind, 'vapp');
	assert.equal(mark?.appId, 'vapp-madonion');
});
