// Real Roblox Studio dock panel registration, layout persistence, and default
// Explorer/Properties visibility (1:1 with RobloxStudioBeta.exe 0.578.0.5780566,
// PE32 i386, ImageBase 0x00400000).
//
// Verified from IDA disassembly and decompilation:
// - StudioDockPanelManager::createDockPanel (0x00da0d30) registers 14 built-in
//   Qtitan::DockWidgetPanel instances in RobloxMainWindow::setupDockWidgets
//   (0x00ed6780..0x00ed746a), including explorerWidgetPanel (ID 1, Right area 2)
//   and propertiesWidgetPanel (ID 2, Right area 2).
// - UpdateUIManager::initDockWidgetActions (0x00d9cc70) registers the 14 dock
//   toggle actions and sets QSize(200, 300) defaults for Explorer (0x00d9ce79)
//   and Properties (0x00d9cef8).
// - UpdateUIManager::initDockWidgets (0x00d9d340) constructs the real widgets:
//   RBX::Studio::ExplorerWidget (0x02e06bb0) and PropertiesWidget::RobloxPropertiesWidget
//   (0x00a0c290).
// - Layout persistence uses QSettings under HKCU\Software\Roblox\RobloxStudio:
//     LayoutSettings\Docking\Revision       (sub_DA22A0, 0x00da22a0)
//     LayoutSettings\<mainWindowStateKey>   (sub_DA2B70, 0x00da2b70)
//     LayoutSettings\Docking\0\<mode>       (sub_DA1FC0, 0x00da1fc0; mode in edit_, play_, pserv_)
// - Root cause of empty right dock on a clean profile:
//   FFlagStudioFixDocsAddedAfterRestore (byte_5844098, registered at 0x00da51d0
//   with string "StudioFixDocsAddedAfterRestore" at 0x03f56bd4) has compiled
//   default 0. Two gates check byte_5844098:
//   1. RobloxMainWindow::createAndShowIDEDoc (0x00ebf170) at 0x00ebf6f1 skips
//      StudioDockPanelManager::restoreLayout (0x00da7b30) when byte_5844098 == 0.
//   2. StudioDockPanelManager::restoreLayout (0x00da7b30) at 0x00da7dd6 skips
//      default Explorer (ID 1, 0x00da7e90) and Properties (ID 2, 0x00da7e9b)
//      restoration when byte_5844098 == 0 and the Start Page panel is open.

import type { GuestMemory } from './memory';
import type { NtFsLike } from '../types';
import { checkToolboxPluginStat, type ToolboxPluginStatCheck } from './robloxStudioPlugins';

export const ROBLOX_STUDIO_DOCK_LAYOUT_VAS = {
	FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE: 0x05844098,
	FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE_NAME: 0x03f56bd4,
	FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE_REG: 0x00da51d0,
	FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY: 0x05863b70,
	FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY_NAME: 0x04ac0c88,
	FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY_REG: 0x01cfdc70,
	INIT_DOCK_WIDGET_ACTIONS: 0x00d9cc70,
	INIT_DOCK_WIDGETS: 0x00d9d340,
	CREATE_DOCK_PANEL: 0x00da0d30,
	QTITAN_STATE_KEY_FN: 0x00da1fc0,
	REVISION_KEY_FN: 0x00da22a0,
	MAIN_WINDOW_STATE_KEY_FN: 0x00da2b70,
	RESTORE_LAYOUT: 0x00da7b30,
	RESTORE_LAYOUT_DEFAULT_GATE: 0x00da7dd6,
	RESTORE_LAYOUT_SHOW_EXPLORER_CALL: 0x00da7e90,
	RESTORE_LAYOUT_SHOW_PROPERTIES_CALL: 0x00da7e9b,
	SAVE_LAYOUT: 0x00da8680,
	SET_DOCK_WIDGET_VISIBLE: 0x00da8f40,
	CREATE_AND_SHOW_IDE_DOC: 0x00ebf170,
	CREATE_AND_SHOW_IDE_DOC_FFLAG_GATE: 0x00ebf6f1,
	CREATE_AND_SHOW_IDE_DOC_RESTORE_CALL: 0x00ebf837,
	SETUP_DOCK_WIDGETS: 0x00ed6780,
	SETUP_ACTIONS: 0x00ed7b60,
	SETUP_UI: 0x00eda060,
	EXPLORER_DEFAULT_SIZE_CTOR: 0x00d9ce79,
	PROPERTIES_DEFAULT_SIZE_CTOR: 0x00d9cef8,
	EXPLORER_WIDGET_CTOR: 0x02e06bb0,
	PROPERTIES_WIDGET_CTOR: 0x00a0c290,
	PLUGIN_DOCK_RESTORE_CALL: 0x02ef77ef,
	BUILTIN_PLUGINS_DISABLE_SUBDIR_FLAG: 0x05837a44,
} as const;

export const ROBLOX_STUDIO_LAYOUT_REGISTRY = {
	ROOT_KEY: 'HKCU\\Software\\Roblox\\RobloxStudio',
	GROUP: 'LayoutSettings',
	REVISION_VALUE: 'LayoutSettings\\Docking\\Revision',
	QTITAN_MODE_PREFIX: 'LayoutSettings\\Docking\\0\\',
	QTITAN_MODES: {
		0: 'edit_',
		1: 'play_',
		2: 'pserv_',
	},
} as const;

export const enum QtitanDockPanelArea {
	Left = 1,
	Right = 2,
	Top = 4,
	Bottom = 8,
}

export interface StudioDockWidgetSpec {
	dockId: number;
	objectName: string;
	title: string;
	defaultArea: QtitanDockPanelArea;
	defaultWidth: number | null;
	defaultHeight: number | null;
	registrationVa: number;
}

// All 14 built-in dock widgets registered by RobloxMainWindow::setupDockWidgets
// (0x00ed6780..0x00ed746a) and UpdateUIManager::initDockWidgetActions (0x00d9cc70).
export const ROBLOX_STUDIO_DOCK_WIDGETS: readonly StudioDockWidgetSpec[] = [
	{
		dockId: 0,
		objectName: 'basicObjectsPanel',
		title: 'Insert Basic Objects',
		defaultArea: QtitanDockPanelArea.Left,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed6b54,
	},
	{
		dockId: 1,
		objectName: 'explorerWidgetPanel',
		title: 'Explorer',
		defaultArea: QtitanDockPanelArea.Right,
		defaultWidth: 200,
		defaultHeight: 300,
		registrationVa: 0x00ed69e6,
	},
	{
		dockId: 2,
		objectName: 'propertiesWidgetPanel',
		title: 'Properties',
		defaultArea: QtitanDockPanelArea.Right,
		defaultWidth: 200,
		defaultHeight: 300,
		registrationVa: 0x00ed6a9d,
	},
	{
		dockId: 3,
		objectName: 'outputWidgetPanel',
		title: 'Output',
		defaultArea: QtitanDockPanelArea.Bottom,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed7166,
	},
	{
		dockId: 4,
		objectName: 'scriptReviewPanel',
		title: 'Script Performance',
		defaultArea: QtitanDockPanelArea.Left,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed6c0b,
	},
	{
		dockId: 5,
		objectName: 'taskSchedulerPanel',
		title: 'Task Scheduler',
		defaultArea: QtitanDockPanelArea.Left,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed6cc2,
	},
	{
		dockId: 6,
		objectName: 'diagnosticsWidgetPanel',
		title: 'Performance',
		defaultArea: QtitanDockPanelArea.Left,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed6d79,
	},
	{
		dockId: 7,
		objectName: 'findReplacePanel',
		title: 'Find All / Replace All',
		defaultArea: QtitanDockPanelArea.Bottom,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed6e30,
	},
	{
		dockId: 9,
		objectName: 'scriptAnalysisPanel',
		title: 'Script Analysis',
		defaultArea: QtitanDockPanelArea.Bottom,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed6ee7,
	},
	{
		dockId: 10,
		objectName: 'codeSnippetPanel',
		title: 'Code Snippet',
		defaultArea: QtitanDockPanelArea.Bottom,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed7245,
	},
	{
		dockId: 11,
		objectName: 'teamCreatePanel',
		title: 'Team Create',
		defaultArea: QtitanDockPanelArea.Left,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed6fb4,
	},
	{
		dockId: 12,
		objectName: 'scriptRecoveryPanel',
		title: 'Script Recovery',
		defaultArea: QtitanDockPanelArea.Left,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed7094,
	},
	{
		dockId: 14,
		objectName: 'teamCreateChatPanel',
		title: 'Chat',
		defaultArea: QtitanDockPanelArea.Left,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed7324,
	},
	{
		dockId: 15,
		objectName: 'internalDebugPanel',
		title: 'Internal Debug',
		defaultArea: QtitanDockPanelArea.Left,
		defaultWidth: null,
		defaultHeight: null,
		registrationVa: 0x00ed7403,
	},
];

export const STUDIO_DEFAULT_DOCK_CLIENT_APP_SETTINGS: Readonly<Record<string, string>> = {
	FFlagStudioFixDocsAddedAfterRestore: 'True',
};

/**
 * Enables Roblox Studio 0.578's FFlagStudioFixDocsAddedAfterRestore (byte_5844098)
 * in a resumed HLE1 snapshot so RobloxMainWindow::createAndShowIDEDoc (0x00ebf170)
 * calls StudioDockPanelManager::restoreLayout (0x00da7b30), which on a clean
 * profile opens the real Explorer (ID 1) and Properties (ID 2) dock panels.
 */
export function enableStudioDefaultDockLayoutFlags(mem: GuestMemory): void {
	mem.writeU8(ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE, 1);
}

export function isStudioDefaultDockLayoutFlagEnabled(mem: GuestMemory): boolean {
	return mem.readU8(ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE) !== 0;
}

/**
 * Disables Roblox Studio 0.578's FFlagLoadCoreScriptsFromPatchOnly (byte_5863B70,
 * registered at 0x01cfdc70 with default 1) in a resumed HLE1 snapshot so Studio
 * loads CoreScripts from staged ExtraContent/scripts/CoreScripts/ instead of
 * failing with "Error loading core scripts: No verified patch could be loaded".
 */
export function enableStudioLocalCoreScriptsFlag(mem: GuestMemory): void {
	mem.writeU8(ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY, 0);
}

export const CORE_SCRIPT_LOCALIZATION_REL_PATHS = Object.freeze([
	'ExtraContent/translations/CoreScriptLocalization.csv',
	'content/translations/CoreScriptLocalization.csv',
] as const);

export interface StudioBootHealthReport {
	flags: {
		fixDocsAddedAfterRestore: { va: number; value: number; enabled: boolean };
		loadCoreScriptsFromPatchOnly: { va: number; value: number; localCoreScriptsActive: boolean };
		builtInPluginsDisableSubdirFlag: {
			va: number;
			value: number;
			appendsOptimizedEmbeddedSignature: boolean;
		};
	};
	pluginDockRestoreCall: {
		va: number;
		hex: string;
		callerVa: number;
		note: string;
	};
	coreScriptLocalization: {
		checkedPaths: string[];
		readable: boolean;
		matchedPath: string | null;
		byteLength: number | null;
		error: string | null;
	};
	toolboxPlugin: ToolboxPluginStatCheck;
}

function joinPosixPath(base: string, rel: string): string {
	const left = base.replace(/\/+$/, '');
	const right = rel.replace(/^\/+/, '');
	return `${left}/${right}`;
}

/**
 * Inspects live Roblox Studio 0.578 boot health indicators across guest memory
 * and the mounted NtFsLike filesystem.
 */
export async function dumpStudioBootHealth(
	mem: GuestMemory,
	fs: Pick<NtFsLike, 'readFileBytes' | 'stat'>,
	studioRootPosix = '/home/user/.wine/drive_c/RobloxStudio',
): Promise<StudioBootHealthReport> {
	const fixDocsVa = ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_STUDIO_FIX_DOCS_ADDED_AFTER_RESTORE;
	const patchOnlyVa = ROBLOX_STUDIO_DOCK_LAYOUT_VAS.FFLAG_LOAD_CORE_SCRIPTS_FROM_PATCH_ONLY;
	const subdirFlagVa = ROBLOX_STUDIO_DOCK_LAYOUT_VAS.BUILTIN_PLUGINS_DISABLE_SUBDIR_FLAG;
	const restoreCallVa = ROBLOX_STUDIO_DOCK_LAYOUT_VAS.PLUGIN_DOCK_RESTORE_CALL;

	const fixDocsVal = mem.readU8(fixDocsVa);
	const patchOnlyVal = mem.readU8(patchOnlyVa);
	const subdirFlagVal = mem.readU8(subdirFlagVa);

	const checkedPaths = CORE_SCRIPT_LOCALIZATION_REL_PATHS.map((rel) =>
		joinPosixPath(studioRootPosix, rel),
	);
	let readable = false;
	let matchedPath: string | null = null;
	let byteLength: number | null = null;
	let locError: string | null = null;
	const locErrors: string[] = [];
	for (const candidate of checkedPaths) {
		try {
			const bytes = await fs.readFileBytes(candidate);
			if (bytes.byteLength > 0) {
				readable = true;
				matchedPath = candidate;
				byteLength = bytes.byteLength;
				locError = null;
				break;
			}
			locErrors.push(`empty file: ${candidate}`);
		} catch (err) {
			locErrors.push(err instanceof Error ? err.message : String(err));
		}
	}
	if (!readable) {
		locError =
			locErrors.length > 0
				? locErrors.join('; ')
				: 'CoreScriptLocalization.csv was empty or missing';
	}

	const toolboxPlugin = await checkToolboxPluginStat(fs, studioRootPosix);

	return {
		flags: {
			fixDocsAddedAfterRestore: {
				va: fixDocsVa,
				value: fixDocsVal,
				enabled: fixDocsVal !== 0,
			},
			loadCoreScriptsFromPatchOnly: {
				va: patchOnlyVa,
				value: patchOnlyVal,
				localCoreScriptsActive: patchOnlyVal === 0,
			},
			builtInPluginsDisableSubdirFlag: {
				va: subdirFlagVa,
				value: subdirFlagVal,
				appendsOptimizedEmbeddedSignature: subdirFlagVal === 0,
			},
		},
		pluginDockRestoreCall: {
			va: restoreCallVa,
			hex: `0x${restoreCallVa.toString(16).padStart(8, '0')}`,
			callerVa: 0x02ef7790,
			note: 'Gated by byte_5844098 == 0 && dword_589D7B0 == 4 when a plugin dock widget initializes.',
		},
		coreScriptLocalization: {
			checkedPaths,
			readable,
			matchedPath,
			byteLength,
			error: locError,
		},
		toolboxPlugin,
	};
}
