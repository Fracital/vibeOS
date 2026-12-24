import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const {
	ROBLOX_STUDIO_DOCK_LAYOUT_VAS,
	ROBLOX_STUDIO_LAYOUT_REGISTRY,
	ROBLOX_STUDIO_DOCK_WIDGETS,
	QtitanDockPanelArea,
	STUDIO_DEFAULT_DOCK_CLIENT_APP_SETTINGS,
	enableStudioDefaultDockLayoutFlags,
	enableStudioLocalCoreScriptsFlag,
	isStudioDefaultDockLayoutFlagEnabled,
} = await import('./robloxDockLayout.ts');

test('all 14 built-in Studio dock actions register with Explorer and Properties on the right dock at 200x300 default', () => {
	assert.equal(ROBLOX_STUDIO_DOCK_WIDGETS.length, 14);

	const ids = new Set(ROBLOX_STUDIO_DOCK_WIDGETS.map((d) => d.dockId));
	assert.equal(ids.size, 14, 'every built-in dock panel must have a unique DockWidgetID');

	const explorer = ROBLOX_STUDIO_DOCK_WIDGETS.find((d) => d.objectName === 'explorerWidgetPanel');
	const properties = ROBLOX_STUDIO_DOCK_WIDGETS.find((d) => d.objectName === 'propertiesWidgetPanel');
	assert.ok(explorer, 'explorerWidgetPanel must be registered');
	assert.ok(properties, 'propertiesWidgetPanel must be registered');

	assert.equal(explorer.dockId, 1);
	assert.equal(explorer.defaultArea, QtitanDockPanelArea.Right);
	assert.equal(explorer.defaultWidth, 200);
	assert.equal(explorer.defaultHeight, 300);

	assert.equal(properties.dockId, 2);
	assert.equal(properties.defaultArea, QtitanDockPanelArea.Right);
	assert.equal(properties.defaultWidth, 200);
	assert.equal(properties.defaultHeight, 300);
});

test('layout persistence registry schema matches HKCU\\Software\\Roblox\\RobloxStudio\\LayoutSettings', () => {
	assert.equal(ROBLOX_STUDIO_LAYOUT_REGISTRY.ROOT_KEY, 'HKCU\\Software\\Roblox\\RobloxStudio');
	assert.equal(ROBLOX_STUDIO_LAYOUT_REGISTRY.REVISION_VALUE, 'LayoutSettings\\Docking\\Revision');
	assert.equal(ROBLOX_STUDIO_LAYOUT_REGISTRY.QTITAN_MODE_PREFIX + ROBLOX_STUDIO_LAYOUT_REGISTRY.QTITAN_MODES[0], 'LayoutSettings\\Docking\\0\\edit_');
	assert.equal(ROBLOX_STUDIO_LAYOUT_REGISTRY.QTITAN_MODE_PREFIX + ROBLOX_STUDIO_LAYOUT_REGISTRY.QTITAN_MODES[1], 'LayoutSettings\\Docking\\0\\play_');
	assert.equal(ROBLOX_STUDIO_LAYOUT_REGISTRY.QTITAN_MODE_PREFIX + ROBLOX_STUDIO_LAYOUT_REGISTRY.QTITAN_MODES[2], 'LayoutSettings\\Docking\\0\\pserv_');
});

test('enableStudioDefaultDockLayoutFlags sets FFlagStudioFixDocsAddedAfterRestore (0x05844098) in guest memory', () => {
	const mem = new GuestMemory(128, 128);
	const va = ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE;
	assert.equal(va, 0x05844098);

	mem.writeU8(va, 0);
	assert.equal(isStudioDefaultDockLayoutFlagEnabled(mem), false);

	enableStudioDefaultDockLayoutFlags(mem);
	assert.equal(isStudioDefaultDockLayoutFlagEnabled(mem), true);
	assert.equal(mem.readU8(va), 1);

	assert.equal(STUDIO_DEFAULT_DOCK_CLIENT_APP_SETTINGS.FFlagStudioFixDocsAddedAfterRestore, 'True');
});

test('vibestudio entry.ts and win32Runner.ts both enable default dock layout flags on snapshot resume', async () => {
	const fs = await import('node:fs');
	const path = await import('node:path');
	const repoRoot = path.resolve(new URL('../../..', import.meta.url).pathname);

	const entrySrc = fs.readFileSync(path.join(repoRoot, 'tooling/vibestudio/entry.ts'), 'utf8');
	assert.match(
		entrySrc,
		/enableStudioDefaultDockLayoutFlags\(hleKernel\.mem\)/,
		'tooling/vibestudio/entry.ts must call enableStudioDefaultDockLayoutFlags(hleKernel.mem) after snapshot restore',
	);

	const runnerSrc = fs.readFileSync(path.join(repoRoot, 'src/dom/win32Runner.ts'), 'utf8');
	assert.match(
		runnerSrc,
		/enableStudioDefaultDockLayoutFlags\(hleKernel\.mem\)/,
		'src/dom/win32Runner.ts must call enableStudioDefaultDockLayoutFlags(hleKernel.mem) after Roblox Studio snapshot restore',
	);
	assert.match(
		entrySrc,
		/enableStudioLocalCoreScriptsFlag\(hleKernel\.mem\)/,
		'tooling/vibestudio/entry.ts must call enableStudioLocalCoreScriptsFlag(hleKernel.mem) after snapshot restore',
	);
	assert.match(
		runnerSrc,
		/enableStudioLocalCoreScriptsFlag\(hleKernel\.mem\)/,
		'src/dom/win32Runner.ts must call enableStudioLocalCoreScriptsFlag(hleKernel.mem) after Roblox Studio snapshot restore',
	);
});

test('enableStudioLocalCoreScriptsFlag clears FFlagLoadCoreScriptsFromPatchOnly (0x05863b70) from 1 to 0', () => {
	const mem = new GuestMemory(128, 128);
	const va = ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY;
	assert.equal(va, 0x05863b70);

	mem.writeU8(va, 1);
	assert.equal(mem.readU8(va), 1);

	enableStudioLocalCoreScriptsFlag(mem);
	assert.equal(mem.readU8(va), 0);
});
