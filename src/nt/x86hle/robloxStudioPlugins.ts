// Ground-truth plugin discovery and mount verification helpers for real
// RobloxStudioBeta.exe 0.578.0.5780566 (PE32 i386, ImageBase 0x00400000).
//
// Verified from decompiled RobloxStudioBeta.exe:
// - AppSettings::AppSettings() (0x00eab4c0) reads <ContentFolder> from
//   AppSettings.xml ("content"), resolves it against QCoreApplication::applicationDirPath()
//   (C:\RobloxStudio), and derives sibling paths by replacing "content" with
//   "BuiltInPlugins" (this+0x08) and "BuiltInStandalonePlugins" (this+0x0c).
// - AppSettings::builtInPluginsPath() (0x00eabfa0) and
//   AppSettings::builtInStandalonePluginsPath() (0x00eac050) append
//   "/Optimized_Embedded_Signature" (0x03f6c600) when flag 0x5837a44 is 0.
// - Plugin directory scanner (0x00be3aa0) enumerates "*.rbxm" (0x03f3575c) and
//   "*.rbxmx" (0x03f35764) via QDir::entryInfoList.
// - Plugin ribbon bridge tables: 0x02eede90 (24 BuiltInPlugins) and 0x02eef680
//   (4 BuiltInStandalonePlugins: TransformDragger, Debugger, CollisionGroupsEditor,
//   PluginManagement).

import type { ChunkedBundleManifest } from '../../dom/chunkedAppBundle';
import type { NtFsLike } from '../types';

export const STUDIO_BUILTIN_PLUGINS_REL_DIR = 'BuiltInPlugins/Optimized_Embedded_Signature';
export const STUDIO_BUILTIN_STANDALONE_PLUGINS_REL_DIR =
	'BuiltInStandalonePlugins/Optimized_Embedded_Signature';
export const TOOLBOX_PLUGIN_REL_PATH = `${STUDIO_BUILTIN_PLUGINS_REL_DIR}/Toolbox.rbxm`;
export const STUDIO_RIBBON_XML_REL_PATH = 'RobloxStudioRibbon.xml';
export const STUDIO_APP_SETTINGS_REL_PATH = 'AppSettings.xml';

export const STUDIO_PLUGIN_EXTENSIONS = Object.freeze(['.rbxm', '.rbxmx'] as const);

// All 24 BuiltInPlugins with compiled-in ribbon bridge entries at 0x02eede90
// (plus key dock-panel plugins Toolbox.rbxm and AssetManager.rbxm).
export const STUDIO_KEY_BUILTIN_PLUGINS = Object.freeze([
	'AlignmentTool.rbxm',
	'AnimationClipEditor.rbxm',
	'AssetImporter.rbxm',
	'AssetManager.rbxm',
	'AvatarImporter.rbxm',
	'DeviceEmulator.rbxm',
	'DraftsWidget.rbxm',
	'GameSettings.rbxm',
	'LayeredClothingEditor.rbxm',
	'MaterialGenerator.rbxm',
	'MaterialManager.rbxm',
	'MoveDragger.rbxm',
	'PivotEditor.rbxm',
	'PlayerEmulator.rbxm',
	'PublishPlaceAs.rbxm',
	'R15Migrator.rbxm',
	'RigGenerator.rbxm',
	'RobloxClassic.rbxm',
	'RotateDragger.rbxm',
	'ScaleDragger.rbxm',
	'SelectDragger.rbxm',
	'TagEditor.rbxm',
	'TerrainToolsV2.rbxm',
	'Toolbox.rbxm',
	'UIEditor.rbxm',
	'ViewSelector.rbxm',
	'WindControl.rbxm',
] as const);

// All 4 BuiltInStandalonePlugins with compiled-in ribbon bridge entries at 0x02eef680.
export const STUDIO_KEY_STANDALONE_PLUGINS = Object.freeze([
	'CollisionGroupsEditor.rbxm',
	'Debugger.rbxm',
	'PluginManagement.rbxm',
	'TransformDragger.rbxm',
] as const);

export interface DiscoveredStudioPlugin {
	fileName: string;
	relativePath: string;
	posixPath: string;
	category: 'BuiltInPlugins' | 'BuiltInStandalonePlugins';
	size: number;
}

export interface StudioPluginDiscoveryResult {
	builtInPlugins: DiscoveredStudioPlugin[];
	standalonePlugins: DiscoveredStudioPlugin[];
	hasRibbonXml: boolean;
	hasAppSettingsXml: boolean;
}

export function isStudioPluginFileName(name: string): boolean {
	const lower = name.toLowerCase();
	return STUDIO_PLUGIN_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function joinPosix(base: string, rel: string): string {
	const left = base.replace(/\/+$/, '');
	const right = rel.replace(/^\/+/, '');
	return `${left}/${right}`;
}

export function isStrictFileStat(
	st: unknown,
): st is { isFile: true; isDirectory: false; size: number } {
	if (!st || typeof st !== 'object') return false;
	const rec = st as { isFile?: unknown; isDirectory?: unknown; size?: unknown };
	return (
		rec.isFile === true &&
		rec.isDirectory === false &&
		typeof rec.size === 'number' &&
		Number.isFinite(rec.size) &&
		rec.size >= 0
	);
}

export interface ToolboxPluginStatCheck {
	path: string;
	exists: boolean;
	ok: boolean;
	isDirectoryType: string;
	isFileType: string;
	isDirectoryValue: unknown;
	isFileValue: unknown;
	size: number | null;
	error: string | null;
}

export async function checkToolboxPluginStat(
	fs: Pick<NtFsLike, 'stat'>,
	studioRootPosix: string,
): Promise<ToolboxPluginStatCheck> {
	const filePosix = joinPosix(studioRootPosix, TOOLBOX_PLUGIN_REL_PATH);
	try {
		const st = await fs.stat(filePosix);
		const rec = (st && typeof st === 'object' ? st : {}) as {
			isDirectory?: unknown;
			isFile?: unknown;
			size?: unknown;
		};
		const ok = isStrictFileStat(st);
		return {
			path: filePosix,
			exists: true,
			ok,
			isDirectoryType: typeof rec.isDirectory,
			isFileType: typeof rec.isFile,
			isDirectoryValue: rec.isDirectory,
			isFileValue: rec.isFile,
			size: typeof rec.size === 'number' && Number.isFinite(rec.size) ? rec.size : null,
			error: ok
				? null
				: `Expected strict boolean NtFsStat (isDirectory===false, isFile===true); got isDirectory=${typeof rec.isDirectory}, isFile=${typeof rec.isFile}`,
		};
	} catch (err) {
		return {
			path: filePosix,
			exists: false,
			ok: false,
			isDirectoryType: 'undefined',
			isFileType: 'undefined',
			isDirectoryValue: undefined,
			isFileValue: undefined,
			size: null,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

async function scanMountedPluginDir(
	fs: NtFsLike,
	studioRootPosix: string,
	relDir: string,
	category: 'BuiltInPlugins' | 'BuiltInStandalonePlugins',
): Promise<DiscoveredStudioPlugin[]> {
	const dirPosix = joinPosix(studioRootPosix, relDir);
	let names: string[];
	try {
		names = await fs.readdir(dirPosix);
	} catch {
		return [];
	}
	const out: DiscoveredStudioPlugin[] = [];
	for (const name of names) {
		if (!isStudioPluginFileName(name)) continue;
		const filePosix = joinPosix(dirPosix, name);
		try {
			const st = await fs.stat(filePosix);
			// Require genuine boolean NtFsStat semantics (DirectVfs treats truthy isDirectory
			// as FILE_ATTRIBUTE_DIRECTORY and skips the entry in QDir::entryInfoList(Files)).
			if (!isStrictFileStat(st)) continue;
			out.push({
				fileName: name,
				relativePath: `${relDir}/${name}`,
				posixPath: filePosix,
				category,
				size: st.size,
			});
		} catch {
			// Skip unreadable entries.
		}
	}
	out.sort((a, b) => a.fileName.localeCompare(b.fileName));
	return out;
}

export async function discoverMountedStudioPlugins(
	fs: NtFsLike,
	studioRootPosix: string,
): Promise<StudioPluginDiscoveryResult> {
	const [builtInPlugins, standalonePlugins, hasRibbonXml, hasAppSettingsXml] = await Promise.all([
		scanMountedPluginDir(fs, studioRootPosix, STUDIO_BUILTIN_PLUGINS_REL_DIR, 'BuiltInPlugins'),
		scanMountedPluginDir(
			fs,
			studioRootPosix,
			STUDIO_BUILTIN_STANDALONE_PLUGINS_REL_DIR,
			'BuiltInStandalonePlugins',
		),
		fs
			.stat(joinPosix(studioRootPosix, STUDIO_RIBBON_XML_REL_PATH))
			.then((st) => isStrictFileStat(st) && st.size > 0)
			.catch(() => false),
		fs
			.stat(joinPosix(studioRootPosix, STUDIO_APP_SETTINGS_REL_PATH))
			.then((st) => isStrictFileStat(st) && st.size > 0)
			.catch(() => false),
	]);
	return {
		builtInPlugins,
		standalonePlugins,
		hasRibbonXml,
		hasAppSettingsXml,
	};
}

export interface ManifestStudioPluginSummary {
	builtInPlugins: string[];
	standalonePlugins: string[];
	hasRibbonXml: boolean;
	hasAppSettingsXml: boolean;
}

export function inspectManifestStudioPlugins(
	manifest: Pick<ChunkedBundleManifest, 'files'>,
): ManifestStudioPluginSummary {
	const builtInPrefix = `${STUDIO_BUILTIN_PLUGINS_REL_DIR.toLowerCase()}/`;
	const standalonePrefix = `${STUDIO_BUILTIN_STANDALONE_PLUGINS_REL_DIR.toLowerCase()}/`;
	const builtInPlugins: string[] = [];
	const standalonePlugins: string[] = [];
	let hasRibbonXml = false;
	let hasAppSettingsXml = false;

	for (const entry of manifest.files) {
		if (!entry || typeof entry.path !== 'string') continue;
		const norm = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
		const lower = norm.toLowerCase();
		if (lower === STUDIO_RIBBON_XML_REL_PATH.toLowerCase()) {
			hasRibbonXml = true;
		} else if (lower === STUDIO_APP_SETTINGS_REL_PATH.toLowerCase()) {
			hasAppSettingsXml = true;
		} else if (lower.startsWith(builtInPrefix)) {
			const fileName = norm.slice(builtInPrefix.length);
			if (!fileName.includes('/') && isStudioPluginFileName(fileName)) {
				builtInPlugins.push(fileName);
			}
		} else if (lower.startsWith(standalonePrefix)) {
			const fileName = norm.slice(standalonePrefix.length);
			if (!fileName.includes('/') && isStudioPluginFileName(fileName)) {
				standalonePlugins.push(fileName);
			}
		}
	}

	builtInPlugins.sort();
	standalonePlugins.sort();
	return {
		builtInPlugins,
		standalonePlugins,
		hasRibbonXml,
		hasAppSettingsXml,
	};
}
