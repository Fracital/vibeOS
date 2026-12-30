import {
	WIN32_COMPAT_PROFILES,
	WINXP_ICON_BASE_URL,
	resolveHostCursorEra,
	type Win32CompatProfile,
	type Win32CompatVersionInfo,
	type Win32CursorChangeEvent,
	type Win32HleSubsystem,
	type Win32TrayIconEvent,
	type Win32WallpaperChangeEvent,
} from './win32Hle';
import type { LiveWin32ProcessInfo } from './liberntDlls';
import {
	DwmCompositor,
	type DwmStyleProfile,
	type DwmWindowSurface,
} from './dwmCompositor';
import {
	CssWallpaperLayer,
	type CssWallpaperConfig,
	type WallpaperCssProperties,
	type WallpaperRegistryInput,
} from './cssWallpaperLayer';
import {
	HostOffloadManager,
	type CursorCssRule,
	type HostCursorKind,
} from './hostOffloadPack';
import {
	applyCustomWindowsTheme,
	parseMsstylesPe,
	parseWindowsThemeIni,
	type ParsedMsstyles,
	type ParsedWindowsTheme,
} from './winThemeLoader';
import { createStompWebView2Host, type WebView2HostAdapter } from './webview2';
import {
	WLX_SAS_ACTION_SHUTDOWN_POWER_OFF,
	WLX_SAS_ACTION_SHUTDOWN_REBOOT,
	WLX_SAS_TYPE_CTRL_ALT_DEL,
	WinlogonSessionController,
	createWinlogonController,
	type WinlogonBootMetrics,
	type WinlogonEra,
} from './winlogon';
import { NtObjectManager, normalizeNtPath } from '../objectManager';
import { AlpcBus, WELL_KNOWN_ALPC_PORTS } from '../alpc';
import {
	InMemoryProcessTable,
	SmssManager,
	type SmssBootReport,
	type SmssObjectManagerHook,
	type SmssProcessRecord,
	type WindowsBootEra,
} from '../smss';
import type { CsrAlpcHook, CsrssServer } from '../csrss';
import {
	BUGCHECK_CRITICAL_PROCESS_DIED,
	eraUsesWininit,
	isDefaultCriticalImageName,
	type BugcheckPayload,
	type WininitDaemon,
} from '../wininit';
import { ServiceControlManager, type ScmBootReport } from '../services';
import { SvchostManager } from '../svchost';
import { LocalSecurityAuthority } from '../lsass';
import { runUserinit, type UserinitResult } from '../userinit';
import type { NtProcessRecord } from '../types';

export type Win32CompatProfileId = Win32CompatProfile;
export type ModernKernelOsProfileId = 'win7' | 'win81' | 'win10' | 'win11';
export type KernelOsProfileId = Win32CompatProfileId | ModernKernelOsProfileId;

export function resolveDwmStyleProfile(profile: KernelOsProfileId): DwmStyleProfile {
	switch (profile) {
		case 'win95':
			return 'classic95';
		case 'win98':
		case 'winme':
			return 'classic98';
		case 'winnt4':
		case 'win2k':
			return 'classic2k';
		case 'winxp':
			return 'luna-blue';
		case 'win7':
			return 'aero-glass';
		case 'win81':
			return 'metro-81';
		case 'win10':
			return 'fluent-10';
		case 'win11':
			return 'mica-11';
	}
}

export const KERNEL_OS_PROFILES: readonly KernelOsProfileId[] = [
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
];

export type UniversalWindowsEra =
	| 'win1'
	| 'win2'
	| 'win30'
	| 'win31'
	| 'winnt31'
	| 'winnt351'
	| KernelOsProfileId;

export const ALL_WINDOWS_DESKTOP_ERAS: readonly UniversalWindowsEra[] = [
	'win1',
	'win2',
	'win30',
	'win31',
	'winnt31',
	'winnt351',
	...KERNEL_OS_PROFILES,
];

export type UniversalProgramCategory = 'accessories' | 'games' | 'system' | 'applications';

export interface UniversalWindowsProgramSpec {
	id: string;
	label: string;
	exeName: string;
	appId: string;
	command: string;
	category: UniversalProgramCategory;
	iconRole: WindowsEraIconRole;
	portableAppId?: string;
}

export const UNIVERSAL_WINDOWS_PROGRAMS: readonly UniversalWindowsProgramSpec[] = [
	// Accessories
	{ id: 'univ-notepad', label: 'Notepad', exeName: 'NOTEPAD.EXE', appId: 'win2k-notepad', command: 'notepad.exe', category: 'accessories', iconRole: 'notepad' },
	{ id: 'univ-calc', label: 'Calculator', exeName: 'CALC.EXE', appId: 'win2k-calc', command: 'calc.exe', category: 'accessories', iconRole: 'calc' },
	{ id: 'univ-paint', label: 'Paint', exeName: 'MSPAINT.EXE', appId: 'winxp-mspaint', command: 'mspaint.exe', category: 'accessories', iconRole: 'paint' },
	{ id: 'univ-wordpad', label: 'WordPad', exeName: 'WORDPAD.EXE', appId: 'winxp-wordpad', command: 'wordpad.exe', category: 'accessories', iconRole: 'write' },
	{ id: 'univ-cmd', label: 'Command Prompt', exeName: 'CMD.EXE', appId: 'terminal', command: 'cmd.exe', category: 'accessories', iconRole: 'terminal' },
	{ id: 'univ-charmap', label: 'Character Map', exeName: 'CHARMAP.EXE', appId: 'winxp-charmap', command: 'charmap.exe', category: 'accessories', iconRole: 'charmap' },
	{ id: 'univ-media', label: 'Media Player', exeName: 'MPLAY32.EXE', appId: 'winxp-mplay32', command: 'mplay32.exe', category: 'accessories', iconRole: 'media' },
	{ id: 'univ-volume', label: 'Volume Control', exeName: 'SNDVOL32.EXE', appId: 'winxp-sndvol32', command: 'sndvol32.exe', category: 'accessories', iconRole: 'volume' },
	// Games
	{ id: 'univ-sol', label: 'Solitaire', exeName: 'SOL.EXE', appId: 'win2k-sol', command: 'sol.exe', category: 'games', iconRole: 'solitaire' },
	{ id: 'univ-winmine', label: 'Minesweeper', exeName: 'WINMINE.EXE', appId: 'win2k-winmine', command: 'winmine.exe', category: 'games', iconRole: 'minesweeper' },
	{ id: 'univ-freecell', label: 'FreeCell', exeName: 'FREECELL.EXE', appId: 'win2k-freecell', command: 'freecell.exe', category: 'games', iconRole: 'games' },
	{ id: 'univ-hearts', label: 'Hearts', exeName: 'MSHEARTS.EXE', appId: 'winxp-mshearts', command: 'mshearts.exe', category: 'games', iconRole: 'hearts' },
	{ id: 'univ-spider', label: 'Spider Solitaire', exeName: 'SPIDER.EXE', appId: 'winxp-spider', command: 'spider.exe', category: 'games', iconRole: 'solitaire' },
	{ id: 'univ-pinball', label: '3D Pinball', exeName: 'PINBALL.EXE', appId: 'winxp-pinball', command: 'pinball.exe', category: 'games', iconRole: 'games' },
	{ id: 'univ-skifree', label: 'SkiFree', exeName: 'SKIFREE.EXE', appId: 'win31-skifree', command: 'skifree', category: 'games', iconRole: 'skifree', portableAppId: 'skifree' },
	// System Tools
	{ id: 'univ-taskmgr', label: 'Task Manager', exeName: 'TASKMGR.EXE', appId: 'win2k-taskmgr', command: 'taskmgr.exe', category: 'system', iconRole: 'taskmgr' },
	{ id: 'univ-regedit', label: 'Registry Editor', exeName: 'REGEDIT.EXE', appId: 'win2k-regedit', command: 'regedit.exe', category: 'system', iconRole: 'regedit' },
	{ id: 'univ-dxdiag', label: 'DirectX Diagnostic', exeName: 'DXDIAG.EXE', appId: 'winxp-dxdiag', command: 'dxdiag.exe', category: 'system', iconRole: 'system-tools' },
	{ id: 'univ-winver', label: 'About Windows', exeName: 'WINVER.EXE', appId: 'winxp-winver', command: 'winver.exe', category: 'system', iconRole: 'info' },
	// Applications
	{ id: 'univ-explorer', label: 'File Explorer', exeName: 'EXPLORER.EXE', appId: 'winxp-explorer', command: 'explorer.exe', category: 'applications', iconRole: 'file-manager' },
	{ id: 'univ-browser', label: 'Web Browser', exeName: 'IEXPLORE.EXE', appId: 'winxp-supermium', command: 'iexplore.exe', category: 'applications', iconRole: 'browser' },
];

export interface UniversalExecutiveEntry {
	exeName: string;
	label: string;
	appId: string;
	command: string;
	iconUrl: string;
	category: UniversalProgramCategory;
}

export interface UniversalProgramManagerGroup {
	id: string;
	title: string;
	grpFile: string;
	items: readonly {
		id: string;
		label: string;
		appId: string;
		command: string;
		iconUrl: string;
		portableAppId?: string;
	}[];
}

export interface UniversalDesktopPopulation {
	era: UniversalWindowsEra;
	shellMode: 'msdos-executive' | 'program-manager' | 'explorer';
	programs: readonly UniversalWindowsProgramSpec[];
	executiveEntries?: readonly UniversalExecutiveEntry[];
	programManagerGroups?: readonly UniversalProgramManagerGroup[];
	desktopIcons?: readonly KernelDesktopIconSpec[];
	startMenuPrograms?: readonly KernelStartMenuEntry[];
}

function resolveUniversalIconEra(era: UniversalWindowsEra): WindowsIconEra {
	if (era === 'win1' || era === 'win2' || era === 'win30' || era === 'win31' || era === 'winnt31' || era === 'winnt351') {
		return 'win31';
	}
	return era;
}

function appendUniversalDesktopIcons(
	profile: KernelOsProfileId,
	baseIcons: readonly KernelDesktopIconSpec[],
): KernelDesktopIconSpec[] {
	const out: KernelDesktopIconSpec[] = [...baseIcons];
	const seenAppIds = new Set<string>(baseIcons.map((i) => i.appId));
	for (const prog of UNIVERSAL_WINDOWS_PROGRAMS) {
		if (seenAppIds.has(prog.appId)) continue;
		seenAppIds.add(prog.appId);
		out.push({
			id: `icon-${prog.id}`,
			label: prog.label,
			appId: prog.appId,
			iconUrl: getWindowsEraIcon(profile, prog.iconRole),
		});
	}
	return out;
}

export function getUniversalDesktopPopulation(era: UniversalWindowsEra): UniversalDesktopPopulation {
	const iconEra = resolveUniversalIconEra(era);
	if (era === 'win1' || era === 'win2') {
		const executiveEntries: UniversalExecutiveEntry[] = UNIVERSAL_WINDOWS_PROGRAMS.map((prog) => ({
			exeName: prog.exeName,
			label: prog.label,
			appId: prog.appId,
			command: prog.command,
			iconUrl: getWindowsEraIcon(iconEra, prog.iconRole),
			category: prog.category,
		}));
		return {
			era,
			shellMode: 'msdos-executive',
			programs: UNIVERSAL_WINDOWS_PROGRAMS,
			executiveEntries,
		};
	}

	if (era === 'win30' || era === 'win31' || era === 'winnt31' || era === 'winnt351') {
		const toGroupItems = (cat: UniversalProgramCategory) =>
			UNIVERSAL_WINDOWS_PROGRAMS.filter((p) => p.category === cat).map((p) => ({
				id: p.id,
				label: p.label,
				appId: p.appId,
				command: p.command,
				iconUrl: getWindowsEraIcon(iconEra, p.iconRole),
				portableAppId: p.portableAppId,
			}));
		const programManagerGroups: UniversalProgramManagerGroup[] = [
			{ id: 'main', title: 'Main', grpFile: 'MAIN.GRP', items: toGroupItems('system') },
			{ id: 'accessories', title: 'Accessories', grpFile: 'ACCESSOR.GRP', items: toGroupItems('accessories') },
			{ id: 'games', title: 'Games', grpFile: 'GAMES.GRP', items: toGroupItems('games') },
			{ id: 'applications', title: 'Applications', grpFile: 'APPS.GRP', items: toGroupItems('applications') },
		];
		return {
			era,
			shellMode: 'program-manager',
			programs: UNIVERSAL_WINDOWS_PROGRAMS,
			programManagerGroups,
		};
	}

	const theme = getKernelOsTheme(era);
	const programsNode = theme.startMenu.find((e) => e.id === 'start-programs');
	return {
		era,
		shellMode: 'explorer',
		programs: UNIVERSAL_WINDOWS_PROGRAMS,
		desktopIcons: theme.desktopIcons,
		startMenuPrograms: programsNode?.children ?? [],
	};
}

export function resolveWin32CompatProfile(profile: KernelOsProfileId): Win32CompatProfileId {
	return profile;
}

export type KernelDesktopChromeStyle =
	| 'classic95'
	| 'classic98'
	| 'classic2k'
	| 'lunaXp'
	| 'aero7'
	| 'metro81'
	| 'fluent10'
	| 'mica11';

export type KernelStartMenuLayout =
	| 'classic'
	| 'xpTwoColumn'
	| 'aero7'
	| 'metro81'
	| 'fluent10'
	| 'mica11';

export interface KernelDesktopIconSpec {
	id: string;
	label: string;
	appId: string;
	iconUrl: string;
	description?: string;
}

export interface KernelQuickLaunchItem {
	id: string;
	label: string;
	appId: string;
	iconUrl: string;
}

export type KernelStartMenuAction = 'run' | 'help' | 'shutdown' | 'logoff' | 'lock' | 'about' | 'load-theme' | 'toggle-seamless';

export interface KernelStartMenuEntry {
	id: string;
	label: string;
	iconUrl?: string;
	appId?: string;
	action?: KernelStartMenuAction;
	separatorBefore?: boolean;
	children?: readonly KernelStartMenuEntry[];
}

export interface KernelAero7Config {
	pinnedApps: readonly KernelStartMenuEntry[];
	places: readonly KernelStartMenuEntry[];
	searchPlaceholder: string;
	shutdownLabel: string;
	hasAeroPeek: boolean;
}

export interface KernelMetroTileSpec {
	id: string;
	label: string;
	appId?: string;
	action?: 'desktop' | KernelStartMenuAction;
	color: string;
	size: 'medium' | 'wide';
	iconUrl: string;
	subtitle?: string;
}

export interface KernelMetro81Config {
	accentColor: string;
	tiles: readonly KernelMetroTileSpec[];
	charms: readonly string[];
}

export interface KernelFluent10TileGroup {
	title: string;
	tiles: readonly KernelMetroTileSpec[];
}

export interface KernelFluent10Config {
	searchPlaceholder: string;
	hasTaskView: boolean;
	hasActionCenter: boolean;
	hasShowDesktopSliver: boolean;
	quickActions: readonly string[];
	tileGroups: readonly KernelFluent10TileGroup[];
}

export interface KernelMica11RecommendedItem {
	id: string;
	label: string;
	subtitle: string;
	appId: string;
	iconUrl: string;
}

export interface KernelMica11Config {
	centeredTaskbar: boolean;
	searchPlaceholder: string;
	pinnedApps: readonly KernelStartMenuEntry[];
	recommended: readonly KernelMica11RecommendedItem[];
	quickSettingsToggles: readonly string[];
}

export interface KernelOsTheme {
	profile: KernelOsProfileId;
	compatProfile: Win32CompatProfileId;
	title: string;
	shortTitle: string;
	versionInfo: Win32CompatVersionInfo;
	versionLabel: string;
	chromeStyle: KernelDesktopChromeStyle;
	startMenuLayout: KernelStartMenuLayout;
	hasQuickLaunch: boolean;
	desktopColor: string;
	desktopBackground: string;
	taskbarBackground: string;
	taskbarHeightPx: number;
	taskbarBorderTop: string;
	startButtonText: string;
	startButtonBackground: string;
	startBannerText: string;
	startBannerBackground: string;
	userName: string;
	desktopIcons: readonly KernelDesktopIconSpec[];
	quickLaunch: readonly KernelQuickLaunchItem[];
	pinnedTaskbarApps?: readonly KernelQuickLaunchItem[];
	startMenu: readonly KernelStartMenuEntry[];
	xpPinnedApps?: readonly KernelStartMenuEntry[];
	xpPlaces?: readonly KernelStartMenuEntry[];
	aero7?: KernelAero7Config;
	metro81?: KernelMetro81Config;
	fluent10?: KernelFluent10Config;
	mica11?: KernelMica11Config;
	defaultCpuCount: number;
	defaultRamMb: number;
}

export interface KernelDesktopTaskItem {
	id: string;
	title: string;
	iconUrl?: string;
	active?: boolean;
	pid?: number;
	hwnd?: number;
	onFocus?: () => void;
	onClose?: () => void;
}

export interface KernelDesktopSessionOptions {
	container: HTMLElement;
	profile: KernelOsProfileId;
	winlogonEra?: WinlogonEra;
	winlogonAutoLogon?: boolean;
	cpuCount?: number;
	ramMb?: number;
	userName?: string;
	onLaunchApp?: (appId: string, compatProfile: Win32CompatProfileId, args?: string) => void;
	onShutdown?: (profile: KernelOsProfileId) => void;
	onBugcheck?: (payload: BugcheckPayload) => void;
	listProcesses?: () => readonly LiveWin32ProcessInfo[];
	onFocusProcess?: (pid: number) => void;
}

export interface NtBootDaemons {
	era: WindowsBootEra;
	objectManager: NtObjectManager;
	alpc: AlpcBus;
	processTable: InMemoryProcessTable;
	smss: SmssManager;
	smssReport: SmssBootReport;
	csrssServers: Map<number, CsrssServer>;
	wininit: WininitDaemon | null;
	scm: ServiceControlManager;
	scmBootReport: ScmBootReport;
	svchost: SvchostManager;
	lsass: LocalSecurityAuthority;
	winlogon: WinlogonSessionController;
	userinitPromise: Promise<UserinitResult>;
	userinitResult: UserinitResult | null;
	shellProcess: SmssProcessRecord | null;
	lastBugcheck: BugcheckPayload | null;
	ntBootDurationMs: number;
}

import {
	modernBrandIcon,
	modernColorIcon,
	modernFluentIcon,
	realCommonIcon,
	realIcon,
	realWallpaperUrl,
	xpIcon,
	getWindowsEraIcon,
	type WindowsEraIconRole,
	type WindowsIconEra,
} from './windowsEraIcons';
export { WIN_MODERN_ICON_BASE_URL, WIN_REAL_ICON_BASE_URL, getWindowsEraIcon } from './windowsEraIcons';
export type { RealWindowsIconSet, WindowsEraIconRole, WindowsEraIconSize, WindowsIconEra } from './windowsEraIcons';

function buildProgramsSubmenu(profile: Win32CompatProfileId): KernelStartMenuEntry[] {
	const isDosPrompt = profile === 'win95' || profile === 'win98' || profile === 'winme';
	const eraIcon = (role: WindowsEraIconRole): string => getWindowsEraIcon(profile, role);

	const accessories: KernelStartMenuEntry[] = [
		{
			id: 'acc-notepad',
			label: 'Notepad',
			appId: 'win2k-notepad',
			iconUrl: eraIcon('notepad'),
		},
		{
			id: 'acc-calc',
			label: 'Calculator',
			appId: 'win2k-calc',
			iconUrl: eraIcon('calc'),
		},
		{
			id: 'acc-paint',
			label: 'Paint',
			appId: 'winxp-mspaint',
			iconUrl: eraIcon('paint'),
		},
		{
			id: 'acc-wordpad',
			label: 'WordPad',
			appId: 'winxp-wordpad',
			iconUrl: eraIcon('write'),
		},
		{
			id: 'acc-cmd',
			label: isDosPrompt ? 'MS-DOS Prompt' : 'Command Prompt',
			appId: 'terminal',
			iconUrl: eraIcon('terminal'),
		},
		{
			id: 'acc-charmap',
			label: 'Character Map',
			appId: 'winxp-charmap',
			iconUrl: eraIcon('charmap'),
		},
		{
			id: 'acc-media',
			label: 'Media Player',
			appId: 'winxp-mplay32',
			iconUrl: eraIcon('media'),
		},
		{
			id: 'acc-volume',
			label: 'Volume Control',
			appId: 'winxp-sndvol32',
			iconUrl: eraIcon('volume'),
		},
	];

	const games: KernelStartMenuEntry[] = [
		{
			id: 'game-sol',
			label: 'Solitaire',
			appId: 'win2k-sol',
			iconUrl: eraIcon('solitaire'),
		},
		{
			id: 'game-winmine',
			label: 'Minesweeper',
			appId: 'win2k-winmine',
			iconUrl: eraIcon('minesweeper'),
		},
		{
			id: 'game-freecell',
			label: 'FreeCell',
			appId: 'win2k-freecell',
			iconUrl: eraIcon('games'),
		},
		{
			id: 'game-hearts',
			label: 'Hearts',
			appId: 'winxp-mshearts',
			iconUrl: eraIcon('hearts'),
		},
		{
			id: 'game-spider',
			label: 'Spider Solitaire',
			appId: 'winxp-spider',
			iconUrl: eraIcon('solitaire'),
		},
		{
			id: 'game-pinball',
			label: '3D Pinball',
			appId: 'winxp-pinball',
			iconUrl: eraIcon('games'),
		},
		{
			id: 'game-skifree',
			label: 'SkiFree',
			appId: 'win31-skifree',
			iconUrl: eraIcon('skifree'),
		},
	];

	const systemTools: KernelStartMenuEntry[] = [
		{
			id: 'sys-taskmgr',
			label: 'Task Manager',
			appId: 'win2k-taskmgr',
			iconUrl: eraIcon('taskmgr'),
		},
		{
			id: 'sys-regedit',
			label: 'Registry Editor',
			appId: 'win2k-regedit',
			iconUrl: eraIcon('regedit'),
		},
		{
			id: 'sys-dxdiag',
			label: 'DirectX Diagnostic',
			appId: 'winxp-dxdiag',
			iconUrl: eraIcon('system-tools'),
		},
		{
			id: 'sys-winver',
			label: 'About Windows',
			appId: 'winxp-winver',
			iconUrl: eraIcon('info'),
		},
	];

	return [
		{
			id: 'prog-accessories',
			label: 'Accessories',
			iconUrl: eraIcon('accessories'),
			children: accessories,
		},
		{
			id: 'prog-games',
			label: 'Games',
			iconUrl: eraIcon('games'),
			children: games,
		},
		{
			id: 'prog-systools',
			label: 'System Tools',
			iconUrl: eraIcon('system-tools'),
			children: systemTools,
		},
		{
			id: 'prog-explorer',
			label: 'Windows Explorer',
			appId: 'winxp-explorer',
			iconUrl: eraIcon('file-manager'),
			separatorBefore: true,
		},
		{
			id: 'prog-iexplore',
			label: 'Internet Explorer',
			appId: 'winxp-supermium',
			iconUrl: eraIcon('browser'),
		},
	];
}

function buildClassicStartMenu(profile: Win32CompatProfileId): KernelStartMenuEntry[] {
	const helpLabel = profile === 'winme' ? 'Help and Support' : 'Help';
	const eraIcon = (role: WindowsEraIconRole): string => getWindowsEraIcon(profile, role);
	return [
		{
			id: 'start-programs',
			label: 'Programs',
			iconUrl: eraIcon('accessories'),
			children: buildProgramsSubmenu(profile),
		},
		{
			id: 'start-documents',
			label: 'Documents',
			appId: 'winxp-explorer',
			iconUrl: eraIcon('folder-documents'),
		},
		{
			id: 'start-settings',
			label: 'Settings',
			appId: 'win2k-regedit',
			iconUrl: eraIcon('control-panel'),
		},
		{
			id: 'start-load-theme',
			label: 'Load Custom Theme (.theme / .msstyles)...',
			action: 'load-theme',
			iconUrl: eraIcon('theme'),
		},
		{
			id: 'start-toggle-seamless',
			label: 'Seamless / Immersive Mode (Host+L)',
			action: 'toggle-seamless',
			iconUrl: eraIcon('desktop'),
		},
		{
			id: 'start-help',
			label: helpLabel,
			action: 'help',
			iconUrl: eraIcon('help'),
			separatorBefore: true,
		},
		{
			id: 'start-run',
			label: 'Run...',
			action: 'run',
			iconUrl: eraIcon('run'),
		},
		{
			id: 'start-shutdown',
			label: 'Shut Down...',
			action: 'shutdown',
			iconUrl: eraIcon('shutdown'),
			separatorBefore: true,
		},
	];
}

function buildXpStartMenu(): {
	startMenu: KernelStartMenuEntry[];
	xpPinnedApps: KernelStartMenuEntry[];
	xpPlaces: KernelStartMenuEntry[];
} {
	const programsChildren = buildProgramsSubmenu('winxp');
	const xpPinnedApps: KernelStartMenuEntry[] = [
		{
			id: 'xp-pin-ie',
			label: 'Internet Explorer',
			appId: 'winxp-supermium',
			iconUrl: xpIcon('web-browser.png'),
		},
		{
			id: 'xp-pin-notepad',
			label: 'Notepad',
			appId: 'win2k-notepad',
			iconUrl: xpIcon('accessories-text-editor.png'),
			separatorBefore: true,
		},
		{
			id: 'xp-pin-paint',
			label: 'Paint',
			appId: 'winxp-mspaint',
			iconUrl: xpIcon('applications-graphics.png'),
		},
		{
			id: 'xp-pin-calc',
			label: 'Calculator',
			appId: 'win2k-calc',
			iconUrl: xpIcon('accessories-calculator.png'),
		},
		{
			id: 'xp-pin-cmd',
			label: 'Command Prompt',
			appId: 'terminal',
			iconUrl: xpIcon('utilities-terminal.png'),
		},
		{
			id: 'xp-pin-taskmgr',
			label: 'Task Manager',
			appId: 'win2k-taskmgr',
			iconUrl: xpIcon('utilities-system-monitor.png'),
		},
		{
			id: 'xp-all-programs',
			label: 'All Programs',
			iconUrl: xpIcon('applications-accessories.png'),
			separatorBefore: true,
			children: programsChildren,
		},
	];

	const xpPlaces: KernelStartMenuEntry[] = [
		{
			id: 'xp-place-docs',
			label: 'My Documents',
			appId: 'winxp-explorer',
			iconUrl: xpIcon('folder-documents.png'),
		},
		{
			id: 'xp-place-computer',
			label: 'My Computer',
			appId: 'winxp-explorer',
			iconUrl: xpIcon('computer.png'),
		},
		{
			id: 'xp-place-network',
			label: 'My Network Places',
			appId: 'winxp-supermium',
			iconUrl: xpIcon('network-workgroup.png'),
		},
		{
			id: 'xp-place-control',
			label: 'Control Panel',
			appId: 'win2k-regedit',
			iconUrl: xpIcon('preferences-system.png'),
			separatorBefore: true,
		},
		{
			id: 'xp-place-help',
			label: 'Help and Support',
			action: 'help',
			iconUrl: xpIcon('help-browser.png'),
			separatorBefore: true,
		},
		{
			id: 'xp-place-run',
			label: 'Run...',
			action: 'run',
			iconUrl: xpIcon('system-run.png'),
		},
	];

	// Unified startMenu tree so callers inspecting theme.startMenu see all standard sections.
	const startMenu: KernelStartMenuEntry[] = [
		{
			id: 'start-programs',
			label: 'Programs',
			iconUrl: xpIcon('applications-accessories.png'),
			children: programsChildren,
		},
		{
			id: 'start-help',
			label: 'Help and Support',
			action: 'help',
			iconUrl: xpIcon('help-browser.png'),
			separatorBefore: true,
		},
		{
			id: 'start-run',
			label: 'Run...',
			action: 'run',
			iconUrl: xpIcon('system-run.png'),
		},
		{
			id: 'start-shutdown',
			label: 'Shut Down...',
			action: 'shutdown',
			iconUrl: xpIcon('system-shutdown.png'),
			separatorBefore: true,
		},
	];

	return { startMenu, xpPinnedApps, xpPlaces };
}

function buildQuickLaunch(profile: Win32CompatProfileId): KernelQuickLaunchItem[] {
	return [
		{
			id: 'ql-ie',
			label: 'Launch Internet Explorer Browser',
			appId: 'winxp-supermium',
			iconUrl: getWindowsEraIcon(profile, 'browser'),
		},
		{
			id: 'ql-explorer',
			label: 'Windows Explorer',
			appId: 'winxp-explorer',
			iconUrl: getWindowsEraIcon(profile, 'file-manager'),
		},
		{
			id: 'ql-cmd',
			label: 'Command Prompt',
			appId: 'terminal',
			iconUrl: getWindowsEraIcon(profile, 'terminal'),
		},
	];
}

const BLISS_WALLPAPER_CSS = realWallpaperUrl('winxp-bliss.jpg');

const WIN7_WALLPAPER_CSS = realWallpaperUrl('win7-img0.jpg');

const WIN81_WALLPAPER_CSS = realWallpaperUrl('win81-img0.jpg');

const WIN10_WALLPAPER_CSS = realWallpaperUrl('win10-img0.jpg');

const WIN11_WALLPAPER_CSS = realWallpaperUrl('win11-img0.jpg');

const MODERN_VERSION_INFOS: Readonly<Record<ModernKernelOsProfileId, Win32CompatVersionInfo>> = {
	win7: {
		profile: 'win7',
		majorVersion: 6,
		minorVersion: 1,
		buildNumber: 7601,
		platformId: 2,
		csdVersion: 'Service Pack 1',
		servicePackMajor: 1,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 4096,
	},
	win81: {
		profile: 'win81',
		majorVersion: 6,
		minorVersion: 3,
		buildNumber: 9600,
		platformId: 2,
		csdVersion: '',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 4096,
	},
	win10: {
		profile: 'win10',
		majorVersion: 10,
		minorVersion: 0,
		buildNumber: 19045,
		platformId: 2,
		csdVersion: '',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 8192,
	},
	win11: {
		profile: 'win11',
		majorVersion: 10,
		minorVersion: 0,
		buildNumber: 22631,
		platformId: 2,
		csdVersion: '',
		servicePackMajor: 0,
		servicePackMinor: 0,
		suiteMask: 0x0100,
		productType: 1,
		totalPhysMb: 16384,
	},
};

function buildUnifiedModernStartMenu(profile: ModernKernelOsProfileId): KernelStartMenuEntry[] {
	const programsChildren = buildProgramsSubmenu(profile);
	return [
		{
			id: 'start-programs',
			label: 'Programs',
			iconUrl: getWindowsEraIcon(profile, 'accessories'),
			children: programsChildren,
		},
		{
			id: 'start-help',
			label: 'Help and Support',
			action: 'help',
			iconUrl: getWindowsEraIcon(profile, 'help'),
			separatorBefore: true,
		},
		{
			id: 'start-run',
			label: 'Run...',
			action: 'run',
			iconUrl: getWindowsEraIcon(profile, 'run'),
		},
		{
			id: 'start-shutdown',
			label: 'Shut Down...',
			action: 'shutdown',
			iconUrl: getWindowsEraIcon(profile, 'shutdown'),
			separatorBefore: true,
		},
	];
}

function buildAero7Config(): KernelAero7Config {
	const programsChildren = buildProgramsSubmenu('win7');
	return {
		pinnedApps: [
			{
				id: 'w7-notepad',
				label: 'Notepad',
				appId: 'win2k-notepad',
				iconUrl: realIcon('win7', 'notepad'),
			},
			{
				id: 'w7-calc',
				label: 'Calculator',
				appId: 'win2k-calc',
				iconUrl: realIcon('win7', 'calc'),
			},
			{
				id: 'w7-paint',
				label: 'Paint',
				appId: 'winxp-mspaint',
				iconUrl: realIcon('win7', 'mspaint'),
			},
			{
				id: 'w7-wordpad',
				label: 'WordPad',
				appId: 'winxp-wordpad',
				iconUrl: realIcon('win7', 'notepad'),
			},
			{
				id: 'w7-cmd',
				label: 'Command Prompt',
				appId: 'terminal',
				iconUrl: realIcon('win7', 'cmd'),
			},
			{
				id: 'w7-taskmgr',
				label: 'Task Manager',
				appId: 'win2k-taskmgr',
				iconUrl: realIcon('win7', 'control-panel'),
			},
			{
				id: 'w7-all-programs',
				label: 'All Programs',
				iconUrl: realIcon('win7', 'folder'),
				separatorBefore: true,
				children: programsChildren,
			},
		],
		places: [
			{
				id: 'w7-place-user',
				label: 'Administrator',
				appId: 'winxp-explorer',
				iconUrl: realIcon('win7', 'user-folder'),
			},
			{
				id: 'w7-place-docs',
				label: 'Documents',
				appId: 'winxp-explorer',
				iconUrl: realIcon('win7', 'folder'),
			},
			{
				id: 'w7-place-pics',
				label: 'Pictures',
				appId: 'winxp-mspaint',
				iconUrl: realIcon('win7', 'mspaint'),
			},
			{
				id: 'w7-place-music',
				label: 'Music',
				appId: 'winxp-mplay32',
				iconUrl: realIcon('win7', 'folder'),
			},
			{
				id: 'w7-place-games',
				label: 'Games',
				appId: 'win2k-sol',
				iconUrl: realIcon('win7', 'folder'),
			},
			{
				id: 'w7-place-computer',
				label: 'Computer',
				appId: 'winxp-explorer',
				iconUrl: realIcon('win7', 'computer'),
				separatorBefore: true,
			},
			{
				id: 'w7-place-control',
				label: 'Control Panel',
				appId: 'win2k-regedit',
				iconUrl: realIcon('win7', 'control-panel'),
				separatorBefore: true,
			},
			{
				id: 'w7-place-devices',
				label: 'Devices and Printers',
				appId: 'winxp-dxdiag',
				iconUrl: realIcon('win7', 'computer'),
			},
			{
				id: 'w7-place-defaults',
				label: 'Default Programs',
				appId: 'winxp-winver',
				iconUrl: realIcon('win7', 'control-panel'),
			},
			{
				id: 'w7-place-help',
				label: 'Help and Support',
				action: 'help',
				iconUrl: realIcon('win7', 'network'),
			},
		],
		searchPlaceholder: 'Search programs and files',
		shutdownLabel: 'Shut down',
		hasAeroPeek: true,
	};
}

function buildMetro81Config(): KernelMetro81Config {
	return {
		accentColor: '#0078D7',
		tiles: [
			{
				id: 'm81-desktop',
				label: 'Desktop',
				action: 'desktop',
				color: '#0078D7',
				size: 'wide',
				iconUrl: realIcon('win81', 'computer'),
				subtitle: 'Return to desktop',
			},
			{
				id: 'm81-explorer',
				label: 'File Explorer',
				appId: 'winxp-explorer',
				color: '#0063B1',
				size: 'wide',
				iconUrl: realIcon('win81', 'explorer'),
				subtitle: 'This PC',
			},
			{
				id: 'm81-notepad',
				label: 'Notepad',
				appId: 'win2k-notepad',
				color: '#0078D7',
				size: 'medium',
				iconUrl: realIcon('win81', 'notepad'),
			},
			{
				id: 'm81-calc',
				label: 'Calculator',
				appId: 'win2k-calc',
				color: '#00A300',
				size: 'medium',
				iconUrl: realIcon('win81', 'calc'),
			},
			{
				id: 'm81-paint',
				label: 'Paint',
				appId: 'winxp-mspaint',
				color: '#DA532C',
				size: 'medium',
				iconUrl: realIcon('win81', 'mspaint'),
			},
			{
				id: 'm81-taskmgr',
				label: 'Task Manager',
				appId: 'win2k-taskmgr',
				color: '#603CBA',
				size: 'medium',
				iconUrl: realIcon('win81', 'control-panel'),
			},
			{
				id: 'm81-regedit',
				label: 'Registry Editor',
				appId: 'win2k-regedit',
				color: '#B91D47',
				size: 'medium',
				iconUrl: realIcon('win81', 'control-panel'),
			},
			{
				id: 'm81-cmd',
				label: 'Command Prompt',
				appId: 'terminal',
				color: '#2B5797',
				size: 'medium',
				iconUrl: realIcon('win81', 'cmd'),
			},
			{
				id: 'm81-control',
				label: 'Control Panel',
				appId: 'winxp-dxdiag',
				color: '#603CBA',
				size: 'medium',
				iconUrl: realIcon('win81', 'control-panel'),
			},
		],
		charms: ['Search', 'Share', 'Start', 'Devices', 'Settings'],
	};
}

function buildFluent10Config(): KernelFluent10Config {
	return {
		searchPlaceholder: 'Type here to search',
		hasTaskView: true,
		hasActionCenter: true,
		hasShowDesktopSliver: true,
		quickActions: ['All settings', 'Network', 'Focus assist', 'Night light', 'Location'],
		tileGroups: [
			{
				title: 'Productivity',
				tiles: [
					{
						id: 'f10-explorer',
						label: 'File Explorer',
						appId: 'winxp-explorer',
						color: '#0063B1',
						size: 'wide',
						iconUrl: realIcon('win10', 'explorer'),
						subtitle: 'This PC',
					},
					{
						id: 'f10-notepad',
						label: 'Notepad',
						appId: 'win2k-notepad',
						color: '#2B5797',
						size: 'medium',
						iconUrl: realIcon('win10', 'notepad'),
					},
					{
						id: 'f10-calc',
						label: 'Calculator',
						appId: 'win2k-calc',
						color: '#107C10',
						size: 'medium',
						iconUrl: realIcon('win10', 'calc'),
					},
					{
						id: 'f10-paint',
						label: 'Paint',
						appId: 'winxp-mspaint',
						color: '#DA532C',
						size: 'medium',
						iconUrl: realIcon('win10', 'mspaint'),
					},
				],
			},
			{
				title: 'Explore',
				tiles: [
					{
						id: 'f10-sol',
						label: 'Solitaire',
						appId: 'win2k-sol',
						color: '#00A300',
						size: 'medium',
						iconUrl: getWindowsEraIcon('win10', 'solitaire'),
					},
					{
						id: 'f10-winmine',
						label: 'Minesweeper',
						appId: 'win2k-winmine',
						color: '#603CBA',
						size: 'medium',
						iconUrl: getWindowsEraIcon('win10', 'minesweeper'),
					},
					{
						id: 'f10-taskmgr',
						label: 'Task Manager',
						appId: 'win2k-taskmgr',
						color: '#4C4A48',
						size: 'medium',
						iconUrl: realIcon('win10', 'control-panel'),
					},
					{
						id: 'f10-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						color: '#2B5797',
						size: 'medium',
						iconUrl: realIcon('win10', 'cmd'),
					},
				],
			},
		],
	};
}

function buildMica11Config(): KernelMica11Config {
	return {
		centeredTaskbar: true,
		searchPlaceholder: 'Search for apps, settings, and documents',
		pinnedApps: [
			{ id: 'w11-explorer', label: 'File Explorer', appId: 'winxp-explorer', iconUrl: realIcon('win11', 'explorer') },
			{ id: 'w11-notepad', label: 'Notepad', appId: 'win2k-notepad', iconUrl: realIcon('win11', 'notepad') },
			{ id: 'w11-calc', label: 'Calculator', appId: 'win2k-calc', iconUrl: realIcon('win11', 'calc') },
			{ id: 'w11-paint', label: 'Paint', appId: 'winxp-mspaint', iconUrl: realIcon('win11', 'mspaint') },
			{ id: 'w11-taskmgr', label: 'Task Manager', appId: 'win2k-taskmgr', iconUrl: realIcon('win11', 'control-panel') },
			{ id: 'w11-terminal', label: 'Terminal', appId: 'terminal', iconUrl: realIcon('win11', 'cmd') },
			{ id: 'w11-regedit', label: 'Registry Editor', appId: 'win2k-regedit', iconUrl: realIcon('win11', 'control-panel') },
			{ id: 'w11-control', label: 'Control Panel', appId: 'win2k-regedit', iconUrl: realIcon('win11', 'control-panel') },
			{ id: 'w11-sol', label: 'Solitaire', appId: 'win2k-sol', iconUrl: getWindowsEraIcon('win11', 'solitaire') },
			{ id: 'w11-mine', label: 'Minesweeper', appId: 'win2k-winmine', iconUrl: getWindowsEraIcon('win11', 'minesweeper') },
		],
		recommended: [
			{
				id: 'w11-rec-welcome',
				label: 'Welcome to Windows 11.txt',
				subtitle: 'Recently added',
				appId: 'win2k-notepad',
				iconUrl: realIcon('win11', 'notepad'),
			},
			{
				id: 'w11-rec-sys32',
				label: 'System32',
				subtitle: '10m ago',
				appId: 'winxp-explorer',
				iconUrl: realIcon('win11', 'folder'),
			},
			{
				id: 'w11-rec-dxdiag',
				label: 'DirectX Diagnostic',
				subtitle: 'Frequently used',
				appId: 'winxp-dxdiag',
				iconUrl: realIcon('win11', 'control-panel'),
			},
			{
				id: 'w11-rec-winver',
				label: 'About Windows',
				subtitle: 'System info',
				appId: 'winxp-winver',
				iconUrl: realIcon('win11', 'computer'),
			},
		],
		quickSettingsToggles: ['Wi-Fi', 'Bluetooth', 'Airplane mode', 'Night light'],
	};
}

interface IndexedStartSearchEntry {
	entry: KernelStartMenuEntry;
	labelLower: string;
	appIdLower: string;
}

const searchableEntriesCache = new WeakMap<KernelOsTheme, readonly IndexedStartSearchEntry[]>();

function getIndexedSearchableEntries(theme: KernelOsTheme): readonly IndexedStartSearchEntry[] {
	const cached = searchableEntriesCache.get(theme);
	if (cached) return cached;

	const results: KernelStartMenuEntry[] = [];
	const seen = new Set<string>();

	const visit = (entries?: readonly KernelStartMenuEntry[]): void => {
		if (!entries) return;
		for (const entry of entries) {
			if (entry.children && entry.children.length > 0) {
				visit(entry.children);
			} else if (entry.appId || entry.action) {
				const key = `${entry.label.toLowerCase()}::${entry.appId ?? entry.action ?? ''}`;
				if (!seen.has(key)) {
					seen.add(key);
					results.push(entry);
				}
			}
		}
	};

	visit(theme.startMenu);
	visit(theme.xpPinnedApps);
	visit(theme.aero7?.pinnedApps);
	visit(theme.aero7?.places);
	visit(theme.mica11?.pinnedApps);

	if (theme.metro81) {
		for (const tile of theme.metro81.tiles) {
			if (!tile.appId) continue;
			const key = `${tile.label.toLowerCase()}::${tile.appId}`;
			if (!seen.has(key)) {
				seen.add(key);
				results.push({ id: tile.id, label: tile.label, appId: tile.appId, iconUrl: tile.iconUrl });
			}
		}
	}

	results.sort((a, b) => a.label.localeCompare(b.label));
	const indexed: IndexedStartSearchEntry[] = results.map((entry) => ({
		entry,
		labelLower: entry.label.toLowerCase(),
		appIdLower: entry.appId ? entry.appId.toLowerCase() : '',
	}));
	searchableEntriesCache.set(theme, indexed);
	return indexed;
}

function collectSearchableEntries(theme: KernelOsTheme): KernelStartMenuEntry[] {
	return getIndexedSearchableEntries(theme).map((item) => item.entry);
}

export function searchKernelStartApps(theme: KernelOsTheme, query: string): KernelStartMenuEntry[] {
	const indexed = getIndexedSearchableEntries(theme);
	const q = query.trim().toLowerCase();
	if (!q) return indexed.map((item) => item.entry);
	const matches: KernelStartMenuEntry[] = [];
	for (const item of indexed) {
		if (item.labelLower.includes(q) || (item.appIdLower.length > 0 && item.appIdLower.includes(q))) {
			matches.push(item.entry);
		}
	}
	return matches;
}

export function getKernelOsTheme(profile: KernelOsProfileId): KernelOsTheme {
	const theme = buildKernelOsThemeBase(profile);
	return {
		...theme,
		desktopIcons: appendUniversalDesktopIcons(profile, theme.desktopIcons),
	};
}

function buildKernelOsThemeBase(profile: KernelOsProfileId): KernelOsTheme {
	const compatProfile = resolveWin32CompatProfile(profile);
	const versionInfo =
		profile === 'win7' || profile === 'win81' || profile === 'win10' || profile === 'win11'
			? MODERN_VERSION_INFOS[profile]
			: WIN32_COMPAT_PROFILES[profile];

	switch (profile) {
		case 'win95':
			return {
				profile: 'win95',
				compatProfile,
				title: 'Windows 95',
				shortTitle: 'Win95',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.00.${versionInfo.buildNumber}`,
				chromeStyle: 'classic95',
				startMenuLayout: 'classic',
				hasQuickLaunch: false,
				desktopColor: '#008080',
				desktopBackground: '#008080',
				taskbarBackground: '#C0C0C0',
				taskbarHeightPx: 28,
				taskbarBorderTop: '#FFFFFF',
				startButtonText: 'Start',
				startButtonBackground: '#C0C0C0',
				startBannerText: 'Windows 95',
				startBannerBackground: '#808080',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-my-computer',
						label: 'My Computer',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('win95', 'computer'),
					},
					{
						id: 'icon-network',
						label: 'Network Neighborhood',
						appId: 'winxp-supermium',
						iconUrl: getWindowsEraIcon('win95', 'network'),
					},
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('win95', 'recycle-bin'),
					},
					{
						id: 'icon-dos',
						label: 'MS-DOS Prompt',
						appId: 'terminal',
						iconUrl: getWindowsEraIcon('win95', 'terminal'),
					},
				],
				quickLaunch: [],
				startMenu: buildClassicStartMenu('win95'),
				defaultCpuCount: 1,
				defaultRamMb: versionInfo.totalPhysMb,
			};

		case 'win98':
			return {
				profile: 'win98',
				compatProfile,
				title: 'Windows 98',
				shortTitle: 'Win98',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.${versionInfo.minorVersion}.${versionInfo.buildNumber} A`,
				chromeStyle: 'classic98',
				startMenuLayout: 'classic',
				hasQuickLaunch: true,
				desktopColor: '#008080',
				desktopBackground: '#008080',
				taskbarBackground: '#C0C0C0',
				taskbarHeightPx: 28,
				taskbarBorderTop: '#FFFFFF',
				startButtonText: 'Start',
				startButtonBackground: '#C0C0C0',
				startBannerText: 'Windows 98',
				startBannerBackground: 'linear-gradient(to top, #000080, #1084D0)',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-my-computer',
						label: 'My Computer',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('win98', 'computer'),
					},
					{
						id: 'icon-my-documents',
						label: 'My Documents',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('win98', 'folder-documents'),
					},
					{
						id: 'icon-network',
						label: 'Network Neighborhood',
						appId: 'winxp-supermium',
						iconUrl: getWindowsEraIcon('win98', 'network'),
					},
					{
						id: 'icon-ie',
						label: 'Internet Explorer',
						appId: 'winxp-supermium',
						iconUrl: getWindowsEraIcon('win98', 'browser'),
					},
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('win98', 'recycle-bin'),
					},
					{
						id: 'icon-dos',
						label: 'MS-DOS Prompt',
						appId: 'terminal',
						iconUrl: getWindowsEraIcon('win98', 'terminal'),
					},
				],
				quickLaunch: buildQuickLaunch('win98'),
				startMenu: buildClassicStartMenu('win98'),
				defaultCpuCount: 1,
				defaultRamMb: versionInfo.totalPhysMb,
			};

		case 'winme':
			return {
				profile: 'winme',
				compatProfile,
				title: 'Windows Millennium Edition',
				shortTitle: 'WinMe',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.${versionInfo.minorVersion}.${versionInfo.buildNumber}`,
				chromeStyle: 'classic2k',
				startMenuLayout: 'classic',
				hasQuickLaunch: true,
				desktopColor: '#008080',
				desktopBackground: '#008080',
				taskbarBackground: '#D4D0C8',
				taskbarHeightPx: 28,
				taskbarBorderTop: '#FFFFFF',
				startButtonText: 'Start',
				startButtonBackground: '#D4D0C8',
				startBannerText: 'Windows Me',
				startBannerBackground: 'linear-gradient(to top, #000080, #1084D0)',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-my-documents',
						label: 'My Documents',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('winme', 'folder-documents'),
					},
					{
						id: 'icon-my-computer',
						label: 'My Computer',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('winme', 'computer'),
					},
					{
						id: 'icon-network',
						label: 'My Network Places',
						appId: 'winxp-supermium',
						iconUrl: getWindowsEraIcon('winme', 'network'),
					},
					{
						id: 'icon-ie',
						label: 'Internet Explorer',
						appId: 'winxp-supermium',
						iconUrl: getWindowsEraIcon('winme', 'browser'),
					},
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('winme', 'recycle-bin'),
					},
					{
						id: 'icon-dos',
						label: 'MS-DOS Prompt',
						appId: 'terminal',
						iconUrl: getWindowsEraIcon('winme', 'terminal'),
					},
				],
				quickLaunch: buildQuickLaunch('winme'),
				startMenu: buildClassicStartMenu('winme'),
				defaultCpuCount: 1,
				defaultRamMb: versionInfo.totalPhysMb,
			};

		case 'winnt4':
			return {
				profile: 'winnt4',
				compatProfile,
				title: 'Windows NT 4.0 Workstation',
				shortTitle: 'WinNT 4.0',
				versionInfo,
				versionLabel: `NT ${versionInfo.majorVersion}.${versionInfo.minorVersion} Build ${versionInfo.buildNumber} SP${versionInfo.servicePackMajor}`,
				chromeStyle: 'classic95',
				startMenuLayout: 'classic',
				hasQuickLaunch: false,
				desktopColor: '#008080',
				desktopBackground: '#008080',
				taskbarBackground: '#C0C0C0',
				taskbarHeightPx: 28,
				taskbarBorderTop: '#FFFFFF',
				startButtonText: 'Start',
				startButtonBackground: '#C0C0C0',
				startBannerText: 'Windows NT Workstation',
				startBannerBackground: '#000080',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-my-computer',
						label: 'My Computer',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('winnt4', 'computer'),
					},
					{
						id: 'icon-network',
						label: 'Network Neighborhood',
						appId: 'winxp-supermium',
						iconUrl: getWindowsEraIcon('winnt4', 'network'),
					},
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('winnt4', 'recycle-bin'),
					},
					{
						id: 'icon-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: getWindowsEraIcon('winnt4', 'terminal'),
					},
				],
				quickLaunch: [],
				startMenu: buildClassicStartMenu('winnt4'),
				defaultCpuCount: 2,
				defaultRamMb: versionInfo.totalPhysMb,
			};

		case 'win2k':
			return {
				profile: 'win2k',
				compatProfile,
				title: 'Windows 2000 Professional',
				shortTitle: 'Win2000',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.00.${versionInfo.buildNumber} SP${versionInfo.servicePackMajor}`,
				chromeStyle: 'classic2k',
				startMenuLayout: 'classic',
				hasQuickLaunch: true,
				desktopColor: '#3A6EA5',
				desktopBackground: '#3A6EA5',
				taskbarBackground: '#D4D0C8',
				taskbarHeightPx: 28,
				taskbarBorderTop: '#FFFFFF',
				startButtonText: 'Start',
				startButtonBackground: '#D4D0C8',
				startBannerText: 'Windows 2000 Professional',
				startBannerBackground: 'linear-gradient(to top, #0A246A, #A6CAF0)',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-my-documents',
						label: 'My Documents',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('win2k', 'folder-documents'),
					},
					{
						id: 'icon-my-computer',
						label: 'My Computer',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('win2k', 'computer'),
					},
					{
						id: 'icon-network',
						label: 'My Network Places',
						appId: 'winxp-supermium',
						iconUrl: getWindowsEraIcon('win2k', 'network'),
					},
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: getWindowsEraIcon('win2k', 'recycle-bin'),
					},
					{
						id: 'icon-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: getWindowsEraIcon('win2k', 'terminal'),
					},
				],
				quickLaunch: buildQuickLaunch('win2k'),
				startMenu: buildClassicStartMenu('win2k'),
				defaultCpuCount: 2,
				defaultRamMb: versionInfo.totalPhysMb,
			};

		case 'winxp': {
			const xpMenu = buildXpStartMenu();
			return {
				profile: 'winxp',
				compatProfile,
				title: 'Windows XP Professional',
				shortTitle: 'WinXP',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.${versionInfo.minorVersion}.${versionInfo.buildNumber} SP${versionInfo.servicePackMajor}`,
				chromeStyle: 'lunaXp',
				startMenuLayout: 'xpTwoColumn',
				hasQuickLaunch: true,
				desktopColor: '#3B6EA5',
				desktopBackground: BLISS_WALLPAPER_CSS,
				taskbarBackground: 'linear-gradient(to bottom, #3F8CF3 0%, #245EDC 12%, #245EDC 88%, #1941A5 100%)',
				taskbarHeightPx: 30,
				taskbarBorderTop: '#4E9BFF',
				startButtonText: 'start',
				startButtonBackground: 'linear-gradient(to bottom, #3C9B3C 0%, #379437 50%, #297A29 100%)',
				startBannerText: 'Administrator',
				startBannerBackground: 'linear-gradient(to right, #1D5BD6 0%, #3B7EE8 55%, #5695F5 100%)',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-my-documents',
						label: 'My Documents',
						appId: 'winxp-explorer',
						iconUrl: xpIcon('folder-documents.png'),
					},
					{
						id: 'icon-my-computer',
						label: 'My Computer',
						appId: 'winxp-explorer',
						iconUrl: xpIcon('computer.png'),
					},
					{
						id: 'icon-network',
						label: 'My Network Places',
						appId: 'winxp-supermium',
						iconUrl: xpIcon('network-workgroup.png'),
					},
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: xpIcon('user-trash.png'),
					},
					{
						id: 'icon-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: xpIcon('utilities-terminal.png'),
					},
				],
				quickLaunch: buildQuickLaunch('winxp'),
				startMenu: xpMenu.startMenu,
				xpPinnedApps: xpMenu.xpPinnedApps,
				xpPlaces: xpMenu.xpPlaces,
				defaultCpuCount: 2,
				defaultRamMb: versionInfo.totalPhysMb,
			};
		}

		case 'win7':
			return {
				profile: 'win7',
				compatProfile,
				title: 'Windows 7 Ultimate',
				shortTitle: 'Win7',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.${versionInfo.minorVersion}.${versionInfo.buildNumber} SP${versionInfo.servicePackMajor}`,
				chromeStyle: 'aero7',
				startMenuLayout: 'aero7',
				hasQuickLaunch: false,
				desktopColor: '#1B5E9E',
				desktopBackground: WIN7_WALLPAPER_CSS,
				taskbarBackground:
					'linear-gradient(to bottom, rgba(35, 62, 92, 0.72) 0%, rgba(16, 30, 48, 0.82) 50%, rgba(10, 20, 34, 0.88) 100%)',
				taskbarHeightPx: 40,
				taskbarBorderTop: 'rgba(255, 255, 255, 0.45)',
				startButtonText: '',
				startButtonBackground:
					'radial-gradient(circle at 50% 25%, #6ed4ff 0%, #1d86d8 42%, #0a3c74 78%, #072242 100%)',
				startBannerText: 'Windows 7 Ultimate',
				startBannerBackground:
					'linear-gradient(to bottom, rgba(24, 48, 76, 0.88), rgba(12, 24, 42, 0.94))',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win7', 'recycle-bin-empty'),
					},
					{
						id: 'icon-computer',
						label: 'Computer',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win7', 'computer'),
					},
					{
						id: 'icon-control',
						label: 'Control Panel',
						appId: 'win2k-regedit',
						iconUrl: realIcon('win7', 'control-panel'),
					},
					{
						id: 'icon-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: realIcon('win7', 'cmd'),
					},
				],
				quickLaunch: [],
				pinnedTaskbarApps: [
					{
						id: 'w7-sb-explorer',
						label: 'Windows Explorer',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win7', 'explorer'),
					},
					{
						id: 'w7-sb-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: realIcon('win7', 'cmd'),
					},
					{
						id: 'w7-sb-notepad',
						label: 'Notepad',
						appId: 'win2k-notepad',
						iconUrl: realIcon('win7', 'notepad'),
					},
				],
				startMenu: buildUnifiedModernStartMenu('win7'),
				aero7: buildAero7Config(),
				defaultCpuCount: 2,
				defaultRamMb: versionInfo.totalPhysMb,
			};

		case 'win81':
			return {
				profile: 'win81',
				compatProfile,
				title: 'Windows 8.1 Pro',
				shortTitle: 'Win8.1',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.${versionInfo.minorVersion}.${versionInfo.buildNumber}`,
				chromeStyle: 'metro81',
				startMenuLayout: 'metro81',
				hasQuickLaunch: false,
				desktopColor: '#0078D7',
				desktopBackground: WIN81_WALLPAPER_CSS,
				taskbarBackground: '#1B1B1B',
				taskbarHeightPx: 40,
				taskbarBorderTop: '#0078D7',
				startButtonText: '',
				startButtonBackground: '#1B1B1B',
				startBannerText: 'Windows 8.1 Pro',
				startBannerBackground: '#0078D7',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win81', 'recycle-bin-empty'),
					},
					{
						id: 'icon-this-pc',
						label: 'This PC',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win81', 'computer'),
					},
					{
						id: 'icon-control',
						label: 'Control Panel',
						appId: 'settings',
						iconUrl: realIcon('win81', 'control-panel'),
					},
					{
						id: 'icon-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: realIcon('win81', 'cmd'),
					},
				],
				quickLaunch: [],
				pinnedTaskbarApps: [
					{
						id: 'w81-sb-explorer',
						label: 'File Explorer',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win81', 'explorer'),
					},
					{
						id: 'w81-sb-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: realIcon('win81', 'cmd'),
					},
					{
						id: 'w81-sb-notepad',
						label: 'Notepad',
						appId: 'win2k-notepad',
						iconUrl: realIcon('win81', 'notepad'),
					},
				],
				startMenu: buildUnifiedModernStartMenu('win81'),
				metro81: buildMetro81Config(),
				defaultCpuCount: 4,
				defaultRamMb: versionInfo.totalPhysMb,
			};

		case 'win10':
			return {
				profile: 'win10',
				compatProfile,
				title: 'Windows 10 Pro',
				shortTitle: 'Win10',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.${versionInfo.minorVersion}.${versionInfo.buildNumber} (22H2)`,
				chromeStyle: 'fluent10',
				startMenuLayout: 'fluent10',
				hasQuickLaunch: false,
				desktopColor: '#004275',
				desktopBackground: WIN10_WALLPAPER_CSS,
				taskbarBackground: 'rgba(16, 16, 16, 0.85)',
				taskbarHeightPx: 40,
				taskbarBorderTop: 'rgba(255, 255, 255, 0.08)',
				startButtonText: '',
				startButtonBackground: 'transparent',
				startBannerText: 'Windows 10 Pro',
				startBannerBackground: 'rgba(24, 24, 24, 0.92)',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win10', 'recycle-bin-empty'),
					},
					{
						id: 'icon-this-pc',
						label: 'This PC',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win10', 'computer'),
					},
					{
						id: 'icon-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: realIcon('win10', 'cmd'),
					},
				],
				quickLaunch: [],
				pinnedTaskbarApps: [
					{
						id: 'w10-sb-explorer',
						label: 'File Explorer',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win10', 'explorer'),
					},
					{
						id: 'w10-sb-notepad',
						label: 'Notepad',
						appId: 'win2k-notepad',
						iconUrl: realIcon('win10', 'notepad'),
					},
					{
						id: 'w10-sb-cmd',
						label: 'Command Prompt',
						appId: 'terminal',
						iconUrl: realIcon('win10', 'cmd'),
					},
				],
				startMenu: buildUnifiedModernStartMenu('win10'),
				fluent10: buildFluent10Config(),
				defaultCpuCount: 4,
				defaultRamMb: versionInfo.totalPhysMb,
			};

		case 'win11':
			return {
				profile: 'win11',
				compatProfile,
				title: 'Windows 11 Pro',
				shortTitle: 'Win11',
				versionInfo,
				versionLabel: `${versionInfo.majorVersion}.${versionInfo.minorVersion}.${versionInfo.buildNumber} (23H2)`,
				chromeStyle: 'mica11',
				startMenuLayout: 'mica11',
				hasQuickLaunch: false,
				desktopColor: '#0E4A8F',
				desktopBackground: WIN11_WALLPAPER_CSS,
				taskbarBackground: 'rgba(32, 32, 32, 0.78)',
				taskbarHeightPx: 48,
				taskbarBorderTop: 'rgba(255, 255, 255, 0.12)',
				startButtonText: '',
				startButtonBackground: 'transparent',
				startBannerText: 'Windows 11 Pro',
				startBannerBackground: 'rgba(32, 32, 32, 0.86)',
				userName: 'Administrator',
				desktopIcons: [
					{
						id: 'icon-recycle',
						label: 'Recycle Bin',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win11', 'recycle-bin-empty'),
					},
					{
						id: 'icon-this-pc',
						label: 'This PC',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win11', 'computer'),
					},
					{
						id: 'icon-terminal',
						label: 'Terminal',
						appId: 'terminal',
						iconUrl: realIcon('win11', 'cmd'),
					},
				],
				quickLaunch: [],
				pinnedTaskbarApps: [
					{
						id: 'w11-sb-explorer',
						label: 'File Explorer',
						appId: 'winxp-explorer',
						iconUrl: realIcon('win11', 'explorer'),
					},
					{
						id: 'w11-sb-notepad',
						label: 'Notepad',
						appId: 'win2k-notepad',
						iconUrl: realIcon('win11', 'notepad'),
					},
					{
						id: 'w11-sb-terminal',
						label: 'Terminal',
						appId: 'terminal',
						iconUrl: realIcon('win11', 'cmd'),
					},
				],
				startMenu: buildUnifiedModernStartMenu('win11'),
				mica11: buildMica11Config(),
				defaultCpuCount: 4,
				defaultRamMb: versionInfo.totalPhysMb,
			};
	}
}

function formatTrayClock(date: Date): string {
	let hours = date.getHours();
	const minutes = String(date.getMinutes()).padStart(2, '0');
	const suffix = hours >= 12 ? 'PM' : 'AM';
	hours = hours % 12;
	if (hours === 0) hours = 12;
	return `${hours}:${minutes} ${suffix}`;
}

function formatTrayDate(date: Date): string {
	return `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()}`;
}

function formatMetroClockTime(date: Date): string {
	let hours = date.getHours() % 12;
	if (hours === 0) hours = 12;
	const minutes = String(date.getMinutes()).padStart(2, '0');
	return `${hours}:${minutes}`;
}

function formatMetroClockDate(date: Date): string {
	const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
	const months = [
		'January',
		'February',
		'March',
		'April',
		'May',
		'June',
		'July',
		'August',
		'September',
		'October',
		'November',
		'December',
	];
	return `${days[date.getDay()]}, ${months[date.getMonth()]} ${date.getDate()}`;
}

function isModernChrome(style: KernelDesktopChromeStyle): boolean {
	return style === 'aero7' || style === 'metro81' || style === 'fluent10' || style === 'mica11';
}

function createIconImg(src: string, className: string, alt = ''): HTMLImageElement {
	const img = document.createElement('img');
	img.className = className;
	img.src = src;
	img.alt = alt;
	img.draggable = false;
	img.decoding = 'async';
	img.loading = 'eager';
	return img;
}

function toSmssBootEra(era: KernelOsProfileId | WinlogonEra): WindowsBootEra {
	switch (era) {
		case 'win2k':
			return 'Win2K';
		case 'winxp':
			return 'WinXP';
		case 'win7':
			return 'Win7';
		case 'win81':
			return 'Win8.1';
		case 'win10':
			return 'Win10';
		case 'win11':
			return 'Win11';
		default:
			return 'NT4';
	}
}

function toScmEra(era: KernelOsProfileId | WinlogonEra): string {
	switch (era) {
		case 'win31':
			return 'win31';
		case 'win95':
			return 'win95';
		case 'win98':
		case 'winme':
			return 'win98';
		case 'winnt4':
		case 'win2k':
			return 'win2k';
		case 'winxp':
			return 'winxp';
		case 'win7':
			return 'win7';
		case 'win81':
			return 'win8';
		case 'win10':
			return 'win10';
		case 'win11':
			return 'win11';
	}
}

function ensureNtParentDirectories(objectManager: NtObjectManager, ntPath: string): void {
	const norm = normalizeNtPath(ntPath);
	const parts = norm.slice(1).split('\\');
	if (parts.length <= 1) return;
	let current = '';
	for (let i = 0; i < parts.length - 1; i++) {
		current += `\\${parts[i]}`;
		objectManager.createObject({
			type: 'Directory',
			path: current,
			permanent: true,
			openIfExists: true,
		});
	}
}

/**
 * Activates a taskbar control immediately on primary pointerdown (avoiding the
 * 80-150 ms pointerup/click delay) while keeping keyboard Enter/Space and
 * programmatic .click() support intact without double-firing.
 */
function bindInstantActivate(el: HTMLElement, handler: (ev: Event) => void): void {
	let handledByPointerDown = false;
	el.addEventListener('pointerdown', (ev: Event) => {
		const pe = ev as PointerEvent;
		if (typeof pe.button === 'number' && pe.button !== 0) return;
		if (pe.ctrlKey || pe.metaKey || pe.shiftKey || pe.altKey) return;
		handledByPointerDown = true;
		handler(ev);
	});
	el.addEventListener('click', (ev: Event) => {
		const me = ev as MouseEvent;
		if (handledByPointerDown) {
			handledByPointerDown = false;
			if (typeof me.detail !== 'number' || me.detail > 0) {
				if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
				return;
			}
		}
		handler(ev);
	});
	el.addEventListener('pointercancel', () => {
		handledByPointerDown = false;
	});
}

function estimateDaemonWorkingSetBytes(imageName: string, svchostMemKb?: number): number {
	if (svchostMemKb !== undefined) return svchostMemKb * 1024;
	switch (imageName.toLowerCase()) {
		case 'system idle process':
			return 24 * 1024;
		case 'system':
			return 240 * 1024;
		case 'smss.exe':
			return 1024 * 1024;
		case 'csrss.exe':
			return 4096 * 1024;
		case 'wininit.exe':
			return 4352 * 1024;
		case 'services.exe':
			return 8192 * 1024;
		case 'lsass.exe':
			return 10240 * 1024;
		case 'lsm.exe':
		case 'fontdrvhost.exe':
			return 3584 * 1024;
		case 'winlogon.exe':
			return 6144 * 1024;
		case 'explorer.exe':
			return 28672 * 1024;
		case 'progman.exe':
			return 6144 * 1024;
		default:
			return 4096 * 1024;
	}
}

export class KernelDesktopSession {
	private readonly container: HTMLElement;
	private _profile: KernelOsProfileId;
	private _theme: KernelOsTheme;
	private cpuCount: number;
	private ramMb: number;
	private userName: string;
	private readonly onLaunchApp?: (appId: string, compatProfile: Win32CompatProfileId, args?: string) => void;
	private readonly onShutdown?: (profile: KernelOsProfileId) => void;
	private readonly onBugcheck?: (payload: BugcheckPayload) => void;
	private readonly listProcesses?: () => readonly LiveWin32ProcessInfo[];
	private readonly onFocusProcess?: (pid: number) => void;

	private rootEl: HTMLDivElement | null = null;
	private surfaceEl: HTMLDivElement | null = null;
	private iconsEl: HTMLDivElement | null = null;
	private marqueeEl: HTMLDivElement | null = null;
	private dialogHostEl: HTMLDivElement | null = null;
	private startMenuEl: HTMLDivElement | null = null;
	private startButtonEl: HTMLButtonElement | null = null;
	private tasksEl: HTMLDivElement | null = null;
	private hwBadgeEl: HTMLSpanElement | null = null;
	private clockEl: HTMLSpanElement | null = null;
	private clockDateEl: HTMLSpanElement | null = null;
	private charmsEl: HTMLDivElement | null = null;
	private metroClockEl: HTMLDivElement | null = null;
	private metroClockTimeEl: HTMLDivElement | null = null;
	private metroClockDateEl: HTMLDivElement | null = null;
	private actionCenterEl: HTMLDivElement | null = null;
	private quickSettingsEl: HTMLDivElement | null = null;
	private searchFlyoutEl: HTMLDivElement | null = null;
	private searchInputEl: HTMLInputElement | null = null;
	private activeSearchResultsEl: HTMLDivElement | null = null;
	private win11SearchFlyoutEl: HTMLDivElement | null = null;
	private win11WidgetsFlyoutEl: HTMLDivElement | null = null;
	private seamlessBtnEl: HTMLButtonElement | null = null;
	private seamlessPillWrapEl: HTMLDivElement | null = null;

	private startMenuOpen = false;
	private charmsOpen = false;
	private actionCenterOpen = false;
	private quickSettingsOpen = false;
	private win11SearchOpen = false;
	private win11WidgetsOpen = false;
	private win11SearchMounted = false;
	private win11WidgetsMounted = false;
	private openSubmenuWraps = new Set<HTMLElement>();
	private taskButtonMap = new Map<
		string,
		{
			btn: HTMLButtonElement;
			img: HTMLImageElement | null;
			lbl: HTMLSpanElement;
			task: KernelDesktopTaskItem;
			active: boolean;
			title: string;
			iconUrl: string;
		}
	>();
	private win11Wv2Host: WebView2HostAdapter | null = null;
	private win11Wv2Containers = new Map<number, HTMLElement>();
	private win11Wv2Controllers: number[] = [];
	private aeroPeekActive = false;
	private desktopShown = false;
	private seamlessMode = false;
	private rightCtrlHeld = false;
	private selectedIconIds = new Set<string>();
	private iconElements = new Map<string, HTMLButtonElement>();
	private manualTasks: KernelDesktopTaskItem[] = [];
	private clockTimer: ReturnType<typeof setInterval> | null = null;
	private processTimer: ReturnType<typeof setInterval> | null = null;
	private disposed = false;

	readonly dwm: DwmCompositor;
	readonly wallpaperLayer: CssWallpaperLayer;
	readonly hostOffload: HostOffloadManager;
	private cursorStyleEl: HTMLStyleElement | null = null;
	private boundWin32Unbind: (() => void) | null = null;
	private readonly trayTooltips = new Map<string, string>();
	private readonly winlogon: WinlogonSessionController;
	private winlogonBootMetrics: WinlogonBootMetrics | null = null;
	private ntBootDaemons!: NtBootDaemons;
	private ntBootUnsubscribe: (() => void) | null = null;
	private windowLayerEl: HTMLDivElement | null = null;
	private contextMenuEl: HTMLDivElement | null = null;
	private toastEl: HTMLDivElement | null = null;
	private toastTimer: ReturnType<typeof setTimeout> | null = null;
	private nextHwnd = 0x1000;
	private framedWindows = new Map<
		number,
		{
			surface: DwmWindowSurface;
			onClose?: () => void;
		}
	>();
	private activeThemeParsed: ParsedWindowsTheme | null = null;
	private activeMsstylesParsed: ParsedMsstyles | null = null;

	private marqueeActive = false;
	private marqueeOriginX = 0;
	private marqueeOriginY = 0;
	private marqueeSurfaceRect: { left: number; top: number; width: number; height: number } | null = null;
	private marqueeIconRects: Array<{ id: string; left: number; top: number; right: number; bottom: number }> = [];
	private lastClockMinuteKey = -1;

	private readonly handleDocumentMouseDown: (ev: MouseEvent) => void;
	private readonly handleDocumentKeyDown: (ev: KeyboardEvent) => void;
	private readonly handleDocumentKeyUp: (ev: KeyboardEvent) => void;
	private readonly handleWindowMouseMove: (ev: MouseEvent) => void;
	private readonly handleWindowMouseUp: () => void;

	constructor(options: KernelDesktopSessionOptions) {
		this.container = options.container;
		this._profile = options.profile;
		this._theme = getKernelOsTheme(options.profile);
		this.cpuCount = Math.max(1, Math.floor(options.cpuCount ?? this._theme.defaultCpuCount));
		this.ramMb = Math.max(64, Math.floor(options.ramMb ?? this._theme.defaultRamMb));
		this.userName = options.userName?.trim() || this._theme.userName;
		this.onLaunchApp = options.onLaunchApp;
		this.onShutdown = options.onShutdown;
		this.onBugcheck = options.onBugcheck;
		this.listProcesses = options.listProcesses;
		this.onFocusProcess = options.onFocusProcess;
		this.dwm = new DwmCompositor({
			profile: resolveDwmStyleProfile(options.profile),
			onWindowAction: (hwnd, action) => {
				if (action === 'close') {
					this.closeFramedWindow(hwnd);
				} else if (action === 'minimize') {
					this.dwm.updateWindow(hwnd, { minimized: true, active: false });
					this.renderTasks();
				} else if (action === 'maximize' || action === 'restore') {
					this.renderTasks();
				}
			},
		});
		this.wallpaperLayer = new CssWallpaperLayer();
		this.hostOffload = new HostOffloadManager({
			era: resolveHostCursorEra(options.profile),
		});

		const initialWinlogonEra: WinlogonEra = options.winlogonEra ?? options.profile;
		this.winlogon = createWinlogonController({
			era: initialWinlogonEra,
			username: this.userName,
			callbacks: {
				onOpenTaskManager: () => {
					this.launchApp('win2k-taskmgr');
				},
				onLock: () => {
					this.closeAllFlyouts();
				},
				onLogoff: () => {
					this.closeAllFlyouts();
				},
				onShutdown: (shutdownAction) => {
					if (shutdownAction === WLX_SAS_ACTION_SHUTDOWN_REBOOT) {
						this.winlogon.fastAutoLogon({ username: this.userName });
						this.winlogonBootMetrics = this.winlogon.getBootMetrics();
					} else {
						this.onShutdown?.(this._profile);
					}
				},
			},
		});
		if (options.winlogonAutoLogon === false) {
			this.winlogon.WlxInitialize({ autoLogon: false, username: this.userName });
		} else {
			this.winlogon.fastAutoLogon({ username: this.userName });
		}
		this.winlogonBootMetrics = this.winlogon.getBootMetrics();
		this.ntBootDaemons = this.bootNtDaemons(initialWinlogonEra);

		this.handleDocumentMouseDown = (ev: MouseEvent) => {
			if (this.disposed) return;
			const target = ev.target as HTMLElement | null;
			if (!target) return;

			if (this.startMenuOpen) {
				if (
					!this.startMenuEl?.contains(target) &&
					!this.startButtonEl?.contains(target) &&
					!target.closest('[data-role="start-trigger"]')
				) {
					this.closeStartMenu();
				}
			}
			if (this.charmsOpen) {
				if (!this.charmsEl?.contains(target) && !target.closest('[data-role="charms-trigger"]')) {
					this.closeCharmsBar();
				}
			}
			if (this.actionCenterOpen) {
				if (
					!this.actionCenterEl?.contains(target) &&
					!target.closest('[data-role="action-center-trigger"]')
				) {
					this.closeActionCenter();
				}
			}
			if (this.quickSettingsOpen) {
				if (
					!this.quickSettingsEl?.contains(target) &&
					!target.closest('[data-role="quick-settings-trigger"]')
				) {
					this.closeQuickSettings();
				}
			}
			if (this.win11SearchOpen) {
				if (
					!this.win11SearchFlyoutEl?.contains(target) &&
					!target.closest('[data-role="win11-search-trigger"]')
				) {
					this.closeWin11Search();
				}
			}
			if (this.win11WidgetsOpen) {
				if (
					!this.win11WidgetsFlyoutEl?.contains(target) &&
					!target.closest('[data-role="win11-widgets-trigger"]')
				) {
					this.closeWin11Widgets();
				}
			}
			if (this.searchFlyoutEl && !this.searchFlyoutEl.hidden) {
				if (
					!this.searchFlyoutEl.contains(target) &&
					!this.searchInputEl?.contains(target)
				) {
					this.searchFlyoutEl.hidden = true;
				}
			}
			if (this.contextMenuEl && !this.contextMenuEl.hidden) {
				if (!this.contextMenuEl.contains(target)) {
					this.contextMenuEl.hidden = true;
				}
			}
		};

		this.handleDocumentKeyDown = (ev: KeyboardEvent) => {
			if (this.disposed) return;
			if (ev.code === 'ControlRight') {
				this.rightCtrlHeld = true;
				return;
			}
			const keyLower = ev.key.toLowerCase();
			if (ev.ctrlKey && ev.altKey && (ev.key === 'Delete' || ev.code === 'Delete' || ev.key === 'End' || ev.code === 'End')) {
				ev.preventDefault();
				ev.stopPropagation();
				this.triggerSas();
				return;
			}
			if (keyLower === 'l' && (this.rightCtrlHeld || (ev.altKey && ev.shiftKey))) {
				ev.preventDefault();
				ev.stopPropagation();
				this.toggleSeamlessMode();
				return;
			}
			if (ev.altKey && ev.key === 'F4') {
				const activeHwnd = this.findActiveFramedHwnd();
				if (activeHwnd !== null) {
					ev.preventDefault();
					ev.stopPropagation();
					this.closeFramedWindow(activeHwnd);
					return;
				}
			}
			if (ev.key === 'Escape') {
				if (this.dialogHostEl && this.dialogHostEl.childElementCount > 0) {
					this.dialogHostEl.innerHTML = '';
					return;
				}
				this.closeAllFlyouts();
			}
		};

		this.handleDocumentKeyUp = (ev: KeyboardEvent) => {
			if (ev.code === 'ControlRight') {
				this.rightCtrlHeld = false;
			}
		};

		this.handleWindowMouseMove = (ev: MouseEvent) => {
			if (!this.marqueeActive || !this.surfaceEl || !this.marqueeEl) return;
			const rect = this.marqueeSurfaceRect ?? this.surfaceEl.getBoundingClientRect();
			const curX = Math.max(0, Math.min(rect.width, ev.clientX - rect.left));
			const curY = Math.max(0, Math.min(rect.height, ev.clientY - rect.top));
			const left = Math.min(this.marqueeOriginX, curX);
			const top = Math.min(this.marqueeOriginY, curY);
			const width = Math.abs(curX - this.marqueeOriginX);
			const height = Math.abs(curY - this.marqueeOriginY);
			const hidden = width < 3 && height < 3;

			this.marqueeEl.style.left = `${left}px`;
			this.marqueeEl.style.top = `${top}px`;
			this.marqueeEl.style.width = `${width}px`;
			this.marqueeEl.style.height = `${height}px`;
			this.marqueeEl.hidden = hidden;

			if (!hidden) {
				const selLeft = rect.left + left;
				const selTop = rect.top + top;
				const selRight = selLeft + width;
				const selBottom = selTop + height;
				this.selectedIconIds.clear();
				for (const ir of this.marqueeIconRects) {
					if (ir.left < selRight && ir.right > selLeft && ir.top < selBottom && ir.bottom > selTop) {
						this.selectedIconIds.add(ir.id);
					}
				}
				this.applyIconSelectionClasses();
			}
		};

		this.handleWindowMouseUp = () => {
			if (!this.marqueeActive) return;
			this.marqueeActive = false;
			this.marqueeSurfaceRect = null;
			this.marqueeIconRects = [];
			if (this.marqueeEl) {
				this.marqueeEl.hidden = true;
			}
		};

		this.mount();
		document.addEventListener('mousedown', this.handleDocumentMouseDown);
		document.addEventListener('keydown', this.handleDocumentKeyDown);
		document.addEventListener('keyup', this.handleDocumentKeyUp);
		window.addEventListener('mousemove', this.handleWindowMouseMove);
		window.addEventListener('mouseup', this.handleWindowMouseUp);

		this.clockTimer = setInterval(() => this.updateClock(), 1000);
		this.processTimer = setInterval(() => this.renderTasks(), 1500);
	}

	get profile(): KernelOsProfileId {
		return this._profile;
	}

	get compatProfile(): Win32CompatProfileId {
		return this._theme.compatProfile;
	}

	get theme(): KernelOsTheme {
		return this._theme;
	}

	getWinlogonController(): WinlogonSessionController {
		return this.winlogon;
	}

	getWinlogonBootMetrics(): WinlogonBootMetrics | null {
		return this.winlogon.getBootMetrics() ?? this.winlogonBootMetrics;
	}

	get ntBootDurationMs(): number {
		return this.ntBootDaemons.ntBootDurationMs;
	}

	getNtBootDaemons(): NtBootDaemons {
		return this.ntBootDaemons;
	}

	getNtProcessList(): LiveWin32ProcessInfo[] {
		const daemons = this.ntBootDaemons;
		const svchostByPid = new Map<number, number>();
		for (const host of daemons.svchost.listHosts()) {
			svchostByPid.set(host.pid, host.memUsageKb);
		}

		const out: LiveWin32ProcessInfo[] = [];
		const seenPids = new Set<number>();

		for (const proc of daemons.processTable.listProcesses()) {
			if (proc.exitCode !== null) continue;
			seenPids.add(proc.pid);
			const svchostMemKb = svchostByPid.get(proc.pid);
			const lower = proc.imageName.toLowerCase();
			out.push({
				pid: proc.pid,
				parentPid: proc.parentPid,
				sessionId: proc.sessionId,
				imageName: proc.imageName,
				windowTitle:
					lower === 'explorer.exe'
						? 'Program Manager'
						: lower === 'progman.exe'
							? 'Program Manager'
							: '',
				workingSetBytes: estimateDaemonWorkingSetBytes(proc.imageName, svchostMemKb),
				cpuMs: proc.pid === 0 ? 1000 : proc.pid === 4 ? 120 : 16,
				startedAt: proc.startedAt,
				handleCount: lower === 'system' ? 420 : lower === 'svchost.exe' ? 180 : 64,
				threadCount: lower === 'system' ? 64 : lower === 'svchost.exe' ? 12 : 4,
				basePriority: proc.pid === 0 ? 0 : proc.critical ? 13 : 8,
			});
		}

		if (this.listProcesses) {
			for (const p of this.listProcesses()) {
				if (seenPids.has(p.pid)) continue;
				seenPids.add(p.pid);
				out.push(p);
			}
		}

		return out;
	}

	private teardownNtDaemons(): void {
		if (this.ntBootUnsubscribe) {
			this.ntBootUnsubscribe();
			this.ntBootUnsubscribe = null;
		}
		if (!this.ntBootDaemons) return;
		this.ntBootDaemons.wininit?.stop();
		for (const csrss of this.ntBootDaemons.csrssServers.values()) {
			csrss.stop();
		}
	}

	private bootNtDaemons(eraInput: KernelOsProfileId | WinlogonEra): NtBootDaemons {
		this.teardownNtDaemons();

		const t0 = performance.now();
		const bootEra = toSmssBootEra(eraInput);
		const scmEra = toScmEra(eraInput);
		const objectManager = new NtObjectManager();
		const alpc = new AlpcBus(objectManager);
		const processTable = new InMemoryProcessTable();

		let daemonsRef: NtBootDaemons | null = null;
		let pendingBugcheck: BugcheckPayload | null = null;
		const handleBugcheck = (payload: BugcheckPayload): void => {
			pendingBugcheck = payload;
			if (daemonsRef) {
				daemonsRef.lastBugcheck = payload;
			}
			this.onBugcheck?.(payload);
		};

		const objectManagerHook: SmssObjectManagerHook = {
			createDirectory: (path: string) => {
				ensureNtParentDirectories(objectManager, path);
				return objectManager.createObject({
					type: 'Directory',
					path,
					permanent: true,
					openIfExists: true,
				}).status;
			},
			createSymbolicLink: (linkPath: string, targetPath: string) => {
				ensureNtParentDirectories(objectManager, linkPath);
				return objectManager.createSymbolicLink(linkPath, targetPath, {
					permanent: true,
					openIfExists: true,
				}).status;
			},
			createSection: (sectionPath: string, imagePath: string) => {
				ensureNtParentDirectories(objectManager, sectionPath);
				return objectManager.createObject({
					type: 'Section',
					path: sectionPath,
					body: { imagePath },
					permanent: true,
					openIfExists: true,
				}).status;
			},
		};

		const alpcHook: CsrAlpcHook = {
			createPort: (portName, sessionId, ownerPid, handler) => {
				ensureNtParentDirectories(objectManager, portName);
				const created = alpc.createPort(
					portName,
					(msg) => handler(msg.payload),
					{ serverPid: ownerPid, permanent: false },
				);
				return {
					portName: created.portName,
					sessionId,
					ownerPid,
					send: (message: unknown) => handler(message),
					close: () => {
						if (created.portHandle > 0) {
							alpc.closeServerPort(created.portHandle, ownerPid);
						}
					},
				};
			},
			closePort: (portName) => {
				alpc.closeServerPort(portName);
			},
		};

		const smss = new SmssManager({
			era: bootEra,
			processorCount: this.cpuCount,
			processTable,
			objectManager: objectManagerHook,
			alpc: alpcHook,
			onBugcheck: handleBugcheck,
		});
		const smssReport = smss.boot();

		const sys32 = `${smss.systemRoot}\\System32`;
		const csrss0 = smssReport.csrssServers.get(0) ?? null;
		const csrss1 = smssReport.csrssServers.get(1) ?? csrss0;

		let scmPid = smssReport.wininitBoot?.servicesProcess.pid ?? 0;
		let lsassPid = smssReport.wininitBoot?.lsassProcess.pid ?? 0;

		if (!eraUsesWininit(bootEra)) {
			const winlogonPid = smssReport.winlogonProcess?.pid ?? smssReport.smssProcess.pid;
			const servicesProc = processTable.spawnProcess({
				parentPid: winlogonPid,
				imageName: 'services.exe',
				imagePath: `${sys32}\\services.exe`,
				commandLine: `${sys32}\\services.exe`,
				sessionId: 0,
				sessionName: 'Services',
				critical: true,
			});
			const lsassProc = processTable.spawnProcess({
				parentPid: winlogonPid,
				imageName: 'lsass.exe',
				imagePath: `${sys32}\\lsass.exe`,
				commandLine: `${sys32}\\lsass.exe`,
				sessionId: 0,
				sessionName: 'Services',
				critical: true,
			});
			csrss0?.registerProcess(servicesProc.pid, servicesProc.imageName, winlogonPid);
			csrss0?.registerProcess(lsassProc.pid, lsassProc.imageName, winlogonPid);
			scmPid = servicesProc.pid;
			lsassPid = lsassProc.pid;

			// Mirror Wininit's critical-process bugcheck hook on pre-Vista NT eras.
			this.ntBootUnsubscribe = processTable.onProcessTerminated((proc) => {
				if (!proc.critical && !isDefaultCriticalImageName(proc.imageName)) return;
				handleBugcheck({
					code: BUGCHECK_CRITICAL_PROCESS_DIED,
					codeName: 'CRITICAL_PROCESS_DIED',
					parameters: [proc.pid >>> 0, 0, proc.sessionId >>> 0, (proc.exitCode ?? 1) >>> 0],
					pid: proc.pid,
					imageName: proc.imageName,
					sessionId: proc.sessionId,
					exitCode: proc.exitCode ?? 1,
					timestamp: Date.now(),
					era: bootEra,
					message: `CRITICAL_PROCESS_DIED (0x000000EF): ${proc.imageName} (PID ${proc.pid}, Session ${proc.sessionId}) terminated unexpectedly with exit code 0x${((proc.exitCode ?? 1) >>> 0).toString(16).padStart(8, '0')}`,
				});
			});
		}

		const scm = new ServiceControlManager({
			era: scmEra,
			scmPid,
			lsassPid,
		});
		const svchost = new SvchostManager({
			systemRoot: smss.systemRoot,
			scmPid,
			pidAllocator: (_group, commandLine) => {
				const hostProc = processTable.spawnProcess({
					parentPid: scmPid,
					imageName: 'svchost.exe',
					imagePath: `${sys32}\\svchost.exe`,
					commandLine,
					sessionId: 0,
					sessionName: 'Services',
					critical: false,
				});
				csrss0?.registerProcess(hostProc.pid, hostProc.imageName, scmPid);
				return hostProc.pid;
			},
		});
		svchost.attachToScm(scm);
		const scmBootReport = scm.bootAutoStartServices();

		const machineName = `VIBEOS-${this._profile.toUpperCase()}`;
		const lsass = new LocalSecurityAuthority({
			machineName,
			defaultUsername: this.userName,
		});
		alpc.createPort(
			WELL_KNOWN_ALPC_PORTS.LSA_AUTH_PORT,
			(msg) => ({ ok: true, opcode: msg.opcode, machineName: lsass.machineName }),
			{ serverPid: lsassPid, permanent: false },
		);

		const interactiveSessionId = eraUsesWininit(bootEra) ? 1 : 0;
		const winlogonPid = smssReport.winlogonProcess?.pid ?? smssReport.smssProcess.pid;
		let shellProcess: SmssProcessRecord | null = null;

		const userinitPromise = runUserinit({
			era: scmEra,
			username: this.userName,
			domain: lsass.machineName,
			userSid: lsass.interactiveUserSid,
			parentPid: winlogonPid,
			kernel: {
				spawnProcessRecord: (imageName: string, commandLine: string, parentPid?: number): NtProcessRecord => {
					const spawned = processTable.spawnProcess({
						parentPid: parentPid ?? winlogonPid,
						imageName,
						imagePath: commandLine,
						commandLine,
						sessionId: interactiveSessionId,
						sessionName: interactiveSessionId === 1 ? 'Console' : 'Services',
						critical: false,
					});
					csrss1?.registerProcess(spawned.pid, spawned.imageName, spawned.parentPid);
					const lower = imageName.toLowerCase();
					if (lower === 'explorer.exe' || lower === 'progman.exe') {
						shellProcess = spawned;
					}
					const ntRec: NtProcessRecord = {
						pid: spawned.pid,
						parentPid: spawned.parentPid,
						imageName: spawned.imageName,
						commandLine: spawned.commandLine,
						sessionName: spawned.sessionName,
						sessionId: spawned.sessionId,
						memUsageKb: Math.round(estimateDaemonWorkingSetBytes(spawned.imageName) / 1024),
						exitCode: null,
						startedAt: spawned.startedAt,
					};
					Object.defineProperty(ntRec, 'exitCode', {
						enumerable: true,
						configurable: true,
						get: () => spawned.exitCode,
						set: (code: number | null) => {
							spawned.exitCode = code;
							if (code !== null) {
								spawned.terminatedAt = Date.now();
							}
						},
					});
					return ntRec;
				},
			},
		});

		const ntBootDurationMs = Math.max(0, performance.now() - t0);
		const daemons: NtBootDaemons = {
			era: bootEra,
			objectManager,
			alpc,
			processTable,
			smss,
			smssReport,
			csrssServers: smssReport.csrssServers,
			wininit: smssReport.wininit,
			scm,
			scmBootReport,
			svchost,
			lsass,
			winlogon: this.winlogon,
			userinitPromise,
			userinitResult: null,
			shellProcess,
			lastBugcheck: pendingBugcheck,
			ntBootDurationMs,
		};
		daemonsRef = daemons;
		userinitPromise.then((res) => {
			daemons.userinitResult = res;
		});

		return daemons;
	}

	triggerSas(): void {
		if (this.disposed) return;
		this.closeAllFlyouts();
		if (this.winlogon.getState() === 'LOCKED') {
			this.winlogon.WlxWkstaLockedSAS(WLX_SAS_TYPE_CTRL_ALT_DEL);
			return;
		}
		this.winlogon.WlxLoggedOnSAS(WLX_SAS_TYPE_CTRL_ALT_DEL);
	}

	lockWorkstation(): void {
		if (this.disposed) return;
		this.closeAllFlyouts();
		this.winlogon.WlxDisplayLockedNotice();
	}

	setProfile(profile: KernelOsProfileId): void {
		if (this.disposed || this._profile === profile) return;
		this._profile = profile;
		this._theme = getKernelOsTheme(profile);
		this.dwm.setProfile(resolveDwmStyleProfile(profile));
		this.hostOffload.setEra(resolveHostCursorEra(profile));
		this.winlogon.setEra(profile);
		this.ntBootDaemons = this.bootNtDaemons(profile);
		this.startMenuOpen = false;
		this.charmsOpen = false;
		this.actionCenterOpen = false;
		this.quickSettingsOpen = false;
		this.win11SearchOpen = false;
		this.win11WidgetsOpen = false;
		this.aeroPeekActive = false;
		this.desktopShown = false;
		this.selectedIconIds.clear();
		this.mount();
	}

	setHardwareSpecs(cpuCount: number, ramMb: number): void {
		if (this.disposed) return;
		this.cpuCount = Math.max(1, Math.floor(cpuCount));
		this.ramMb = Math.max(64, Math.floor(ramMb));
		this.updateHardwareBadge();
	}

	syncTasks(tasks?: readonly KernelDesktopTaskItem[]): void {
		if (this.disposed) return;
		if (tasks) {
			this.manualTasks = tasks.map((t) => ({ ...t }));
		}
		this.renderTasks();
	}

	launchApp(appId: string, args?: string): void {
		if (this.disposed) return;
		this.closeAllFlyouts();
		const normalized = appId.trim().toLowerCase();
		const resolvedAppId =
			normalized === 'winxp-explorer' ||
			normalized === 'explorer' ||
			normalized === 'explorer.exe'
				? `explorer:${this._profile}`
				: appId;
		this.onLaunchApp?.(resolvedAppId, resolveWin32CompatProfile(this._profile), args);
		this.renderTasks();
	}

	isSeamlessMode(): boolean {
		return this.seamlessMode;
	}

	setSeamlessMode(enabled: boolean): void {
		if (this.disposed) return;
		this.seamlessMode = enabled;
		this.applySeamlessVisualState();
		this.showToast(
			enabled
				? 'Seamless / Immersive Mode enabled (press Host+L or Alt+Shift+L to exit)'
				: 'Exited Seamless / Immersive Mode'
		);
	}

	toggleSeamlessMode(): void {
		this.setSeamlessMode(!this.seamlessMode);
	}

	private applySeamlessVisualState(): void {
		const enabled = this.seamlessMode;
		if (this.rootEl) {
			this.rootEl.classList.toggle('w32-kdesk--seamless', enabled);
		}
		if (this.seamlessBtnEl) {
			this.seamlessBtnEl.classList.toggle('is-active', enabled);
			this.seamlessBtnEl.textContent = enabled ? 'Exit Seamless' : 'Seamless';
			this.seamlessBtnEl.setAttribute('aria-pressed', String(enabled));
		}
		if (this.seamlessPillWrapEl) {
			this.seamlessPillWrapEl.hidden = !enabled;
		}
		const hostWin = this.container.closest?.('.vo-window') as HTMLElement | null;
		if (hostWin) {
			hostWin.classList.toggle('w32-kdesk-window-seamless', enabled);
		}
	}

	closeAllFlyouts(): void {
		this.closeStartMenu();
		this.closeCharmsBar();
		this.closeActionCenter();
		this.closeQuickSettings();
		this.closeWin11Search();
		this.closeWin11Widgets();
		if (this.searchFlyoutEl) this.searchFlyoutEl.hidden = true;
		if (this.contextMenuEl) this.contextMenuEl.hidden = true;
	}

	openStartMenu(): void {
		if (this.disposed || this.startMenuOpen) return;
		this.closeCharmsBar();
		this.closeActionCenter();
		this.closeQuickSettings();
		this.closeWin11Search();
		this.closeWin11Widgets();
		if (this.searchFlyoutEl) this.searchFlyoutEl.hidden = true;
		this.startMenuOpen = true;
		if (this.startMenuEl) {
			this.startMenuEl.hidden = false;
			this.startMenuEl.classList.add('start-menu--open');
			this.startMenuEl.setAttribute('data-open', 'true');
		}
		if (this.startButtonEl) {
			this.startButtonEl.classList.add('is-open');
			this.startButtonEl.setAttribute('aria-expanded', 'true');
		}
	}

	closeStartMenu(): void {
		if (this.disposed || !this.startMenuOpen) return;
		this.startMenuOpen = false;
		if (this.openSubmenuWraps.size > 0) {
			for (const wrap of this.openSubmenuWraps) {
				wrap.classList.remove('is-subopen');
			}
			this.openSubmenuWraps.clear();
		}
		if (this.startMenuEl) {
			this.startMenuEl.hidden = true;
			this.startMenuEl.classList.remove('start-menu--open');
			this.startMenuEl.setAttribute('data-open', 'false');
		}
		if (this.startButtonEl) {
			this.startButtonEl.classList.remove('is-open');
			this.startButtonEl.setAttribute('aria-expanded', 'false');
		}
	}

	toggleStartMenu(): void {
		if (this.startMenuOpen) {
			this.closeStartMenu();
		} else {
			this.openStartMenu();
		}
	}

	setAeroPeek(active: boolean): void {
		if (this.disposed || this.aeroPeekActive === active) return;
		this.aeroPeekActive = active;
		this.rootEl?.classList.toggle('is-aero-peek', active || this.desktopShown);
	}

	toggleShowDesktop(): void {
		if (this.disposed) return;
		this.closeAllFlyouts();
		this.desktopShown = !this.desktopShown;
		this.rootEl?.classList.toggle('is-aero-peek', this.desktopShown || this.aeroPeekActive);
		this.rootEl?.classList.toggle('is-desktop-shown', this.desktopShown);
	}

	openCharmsBar(): void {
		if (this.disposed || !this.charmsEl) return;
		this.closeStartMenu();
		this.closeActionCenter();
		this.closeQuickSettings();
		this.charmsOpen = true;
		this.charmsEl.hidden = false;
		if (this.metroClockEl) this.metroClockEl.hidden = false;
		this.updateClock(true);
	}

	closeCharmsBar(): void {
		if (this.disposed || !this.charmsOpen) return;
		this.charmsOpen = false;
		if (this.charmsEl) this.charmsEl.hidden = true;
		if (this.metroClockEl) this.metroClockEl.hidden = true;
	}

	toggleCharmsBar(): void {
		if (this.charmsOpen) {
			this.closeCharmsBar();
		} else {
			this.openCharmsBar();
		}
	}

	openActionCenter(): void {
		if (this.disposed || !this.actionCenterEl) return;
		this.closeStartMenu();
		this.closeQuickSettings();
		if (this.searchFlyoutEl) this.searchFlyoutEl.hidden = true;
		this.actionCenterOpen = true;
		this.actionCenterEl.hidden = false;
	}

	closeActionCenter(): void {
		if (this.disposed || !this.actionCenterOpen) return;
		this.actionCenterOpen = false;
		if (this.actionCenterEl) this.actionCenterEl.hidden = true;
	}

	toggleActionCenter(): void {
		if (this.actionCenterOpen) {
			this.closeActionCenter();
		} else {
			this.openActionCenter();
		}
	}

	openQuickSettings(): void {
		if (this.disposed || !this.quickSettingsEl) return;
		this.closeStartMenu();
		this.closeActionCenter();
		this.closeWin11Search();
		this.closeWin11Widgets();
		this.quickSettingsOpen = true;
		this.quickSettingsEl.hidden = false;
	}

	closeQuickSettings(): void {
		if (this.disposed || !this.quickSettingsOpen) return;
		this.quickSettingsOpen = false;
		if (this.quickSettingsEl) this.quickSettingsEl.hidden = true;
	}

	toggleQuickSettings(): void {
		if (this.quickSettingsOpen) {
			this.closeQuickSettings();
		} else {
			this.openQuickSettings();
		}
	}

	openWin11Search(): void {
		if (this.disposed || !this.win11SearchFlyoutEl) return;
		this.closeStartMenu();
		this.closeQuickSettings();
		this.closeWin11Widgets();
		if (!this.win11SearchMounted && this._theme.mica11) {
			this.win11SearchMounted = true;
			this.mountWin11WebViewPanel(
				this.win11SearchFlyoutEl,
				1102,
				0x1102,
				580,
				460,
				this.buildWin11SearchWebViewHtml(this._theme, this._theme.mica11),
			);
		}
		this.win11SearchOpen = true;
		this.win11SearchFlyoutEl.hidden = false;
		this.win11Wv2Host?.postWebMessage(1102, JSON.stringify({ type: 'focus-search' }), true);
	}

	closeWin11Search(): void {
		if (this.disposed || !this.win11SearchOpen) return;
		this.win11SearchOpen = false;
		if (this.win11SearchFlyoutEl) this.win11SearchFlyoutEl.hidden = true;
	}

	toggleWin11Search(): void {
		if (this.win11SearchOpen) {
			this.closeWin11Search();
		} else {
			this.openWin11Search();
		}
	}

	openWin11Widgets(): void {
		if (this.disposed || !this.win11WidgetsFlyoutEl) return;
		this.closeStartMenu();
		this.closeQuickSettings();
		this.closeWin11Search();
		if (!this.win11WidgetsMounted) {
			this.win11WidgetsMounted = true;
			this.mountWin11WebViewPanel(
				this.win11WidgetsFlyoutEl,
				1103,
				0x1103,
				380,
				480,
				this.buildWin11WidgetsWebViewHtml(this._theme),
			);
		}
		this.win11WidgetsOpen = true;
		this.win11WidgetsFlyoutEl.hidden = false;
	}

	closeWin11Widgets(): void {
		if (this.disposed || !this.win11WidgetsOpen) return;
		this.win11WidgetsOpen = false;
		if (this.win11WidgetsFlyoutEl) this.win11WidgetsFlyoutEl.hidden = true;
	}

	toggleWin11Widgets(): void {
		if (this.win11WidgetsOpen) {
			this.closeWin11Widgets();
		} else {
			this.openWin11Widgets();
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (this.clockTimer !== null) {
			clearInterval(this.clockTimer);
			this.clockTimer = null;
		}
		if (this.processTimer !== null) {
			clearInterval(this.processTimer);
			this.processTimer = null;
		}
		if (this.toastTimer !== null) {
			clearTimeout(this.toastTimer);
			this.toastTimer = null;
		}
		this.teardownWin11WebViews();
		for (const [hwnd, entry] of Array.from(this.framedWindows.entries())) {
			this.framedWindows.delete(hwnd);
			this.dwm.destroyWindow(hwnd);
			entry.onClose?.();
		}
		this.dwm.setContainer(null);
		if (this.boundWin32Unbind) {
			this.boundWin32Unbind();
			this.boundWin32Unbind = null;
		}
		this.trayTooltips.clear();
		this.cursorStyleEl = null;
		this.wallpaperLayer.dispose();
		this.teardownNtDaemons();
		this.winlogon.dispose();
		this.windowLayerEl = null;
		this.contextMenuEl = null;
		this.toastEl = null;
		if (this.seamlessMode) {
			this.seamlessMode = false;
			const hostWin = this.container.closest?.('.vo-window') as HTMLElement | null;
			hostWin?.classList.remove('w32-kdesk-window-seamless');
		}
		document.removeEventListener('mousedown', this.handleDocumentMouseDown);
		document.removeEventListener('keydown', this.handleDocumentKeyDown);
		document.removeEventListener('keyup', this.handleDocumentKeyUp);
		window.removeEventListener('mousemove', this.handleWindowMouseMove);
		window.removeEventListener('mouseup', this.handleWindowMouseUp);
		if (this.rootEl && this.rootEl.parentNode === this.container) {
			this.container.removeChild(this.rootEl);
		}
		this.rootEl = null;
		this.surfaceEl = null;
		this.iconsEl = null;
		this.marqueeEl = null;
		this.dialogHostEl = null;
		this.startMenuEl = null;
		this.startButtonEl = null;
		this.tasksEl = null;
		this.hwBadgeEl = null;
		this.clockEl = null;
		this.clockDateEl = null;
		this.charmsEl = null;
		this.metroClockEl = null;
		this.metroClockTimeEl = null;
		this.metroClockDateEl = null;
		this.actionCenterEl = null;
		this.quickSettingsEl = null;
		this.searchFlyoutEl = null;
		this.searchInputEl = null;
		this.activeSearchResultsEl = null;
		this.win11SearchFlyoutEl = null;
		this.win11WidgetsFlyoutEl = null;
		this.seamlessBtnEl = null;
		this.seamlessPillWrapEl = null;
		this.iconElements.clear();
		this.selectedIconIds.clear();
		this.openSubmenuWraps.clear();
		this.taskButtonMap.clear();
		this.lastTasksSignature = '';
	}

	private mount(): void {
		const theme = this._theme;
		this.teardownWin11WebViews();
		this.iconElements.clear();
		this.openSubmenuWraps.clear();
		this.taskButtonMap.clear();
		this.lastTasksSignature = '';

		const root = document.createElement('div');
		root.className = `w32-kdesk w32-kdesk--${theme.profile} w32-kdesk--${theme.chromeStyle}`;
		root.dataset.profile = theme.profile;
		root.dataset.dwmProfile = resolveDwmStyleProfile(theme.profile);
		root.style.setProperty('--kdesk-bg-color', theme.desktopColor);
		root.style.setProperty('--kdesk-bg', theme.desktopBackground);
		this.wallpaperLayer.setWallpaper({
			imageUrl: theme.desktopBackground,
			backgroundColor: theme.desktopColor,
		});
		root.style.setProperty('--kdesk-taskbar-bg', theme.taskbarBackground);
		root.style.setProperty('--kdesk-taskbar-h', `${theme.taskbarHeightPx}px`);
		root.style.setProperty('--kdesk-taskbar-border', theme.taskbarBorderTop);
		root.style.setProperty('--kdesk-start-bg', theme.startButtonBackground);
		root.style.setProperty('--kdesk-banner-bg', theme.startBannerBackground);

		// Drag-and-drop .theme / .msstyles files directly onto the Windows desktop
		root.addEventListener('dragover', (ev) => {
			if (ev.dataTransfer && Array.from(ev.dataTransfer.types).includes('Files')) {
				ev.preventDefault();
				ev.dataTransfer.dropEffect = 'copy';
			}
		});
		root.addEventListener('drop', (ev) => {
			const files = ev.dataTransfer?.files;
			if (!files || files.length === 0) return;
			for (const file of Array.from(files)) {
				const lower = file.name.toLowerCase();
				if (lower.endsWith('.theme') || lower.endsWith('.msstyles') || lower.endsWith('.ini')) {
					ev.preventDefault();
					void this.loadThemeFile(file);
					break;
				}
			}
		});

		// Desktop surface with icon grid, marquee box, DWM window layer, and inline modal dialog host.
		const surface = document.createElement('div');
		surface.className = 'w32-kdesk-surface';
		surface.addEventListener('contextmenu', (ev) => {
			const target = ev.target as HTMLElement | null;
			if (target && target.closest('.w32-dwm-win, .w32-kdesk-dialog')) return;
			ev.preventDefault();
			const rect = surface.getBoundingClientRect();
			this.openDesktopContextMenu(ev.clientX - rect.left, ev.clientY - rect.top);
		});
		surface.addEventListener('mousedown', (ev) => {
			if (ev.button !== 0) return;
			const target = ev.target as HTMLElement | null;
			if (target && target.closest('.w32-kdesk-icon, .w32-kdesk-dialog, .w32-dwm-win, .w32-kdesk-ctxmenu')) {
				return;
			}
			this.closeStartMenu();
			if (!ev.ctrlKey && !ev.metaKey) {
				this.selectedIconIds.clear();
				this.applyIconSelectionClasses();
			}
			const rect = surface.getBoundingClientRect();
			this.marqueeActive = true;
			this.marqueeSurfaceRect = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
			this.marqueeIconRects = [];
			for (const [id, el] of this.iconElements) {
				const ir = el.getBoundingClientRect();
				this.marqueeIconRects.push({ id, left: ir.left, top: ir.top, right: ir.right, bottom: ir.bottom });
			}
			this.marqueeOriginX = ev.clientX - rect.left;
			this.marqueeOriginY = ev.clientY - rect.top;
			if (this.marqueeEl) {
				this.marqueeEl.style.left = `${this.marqueeOriginX}px`;
				this.marqueeEl.style.top = `${this.marqueeOriginY}px`;
				this.marqueeEl.style.width = '0px';
				this.marqueeEl.style.height = '0px';
				this.marqueeEl.hidden = true;
			}
		});

		const iconsGrid = document.createElement('div');
		iconsGrid.className = 'w32-kdesk-icons';
		for (const spec of theme.desktopIcons) {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-icon';
			btn.dataset.iconId = spec.id;
			btn.dataset.appId = spec.appId;

			const img = document.createElement('img');
			img.className = 'w32-kdesk-icon-img';
			img.src = spec.iconUrl;
			img.alt = '';
			img.draggable = false;

			const label = document.createElement('span');
			label.className = 'w32-kdesk-icon-label';
			label.textContent = spec.label;

			btn.append(img, label);
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.closeStartMenu();
				if (ev.ctrlKey || ev.metaKey) {
					if (this.selectedIconIds.has(spec.id)) {
						this.selectedIconIds.delete(spec.id);
					} else {
						this.selectedIconIds.add(spec.id);
					}
				} else {
					this.selectedIconIds.clear();
					this.selectedIconIds.add(spec.id);
				}
				this.applyIconSelectionClasses();
			});
			btn.addEventListener('dblclick', (ev) => {
				ev.stopPropagation();
				this.launchApp(spec.appId);
			});
			btn.addEventListener('keydown', (ev) => {
				if (ev.key === 'Enter') {
					ev.preventDefault();
					this.launchApp(spec.appId);
				}
			});

			iconsGrid.appendChild(btn);
			this.iconElements.set(spec.id, btn);
		}

		const marquee = document.createElement('div');
		marquee.className = 'w32-kdesk-marquee';
		marquee.hidden = true;

		const dialogHost = document.createElement('div');
		dialogHost.className = 'w32-kdesk-dialog-host';

		surface.append(iconsGrid, marquee, dialogHost);

		// Start menu popup (or full-screen Metro Start Screen for Win 8.1).
		const startMenu = this.buildStartMenuElement(theme);
		startMenu.hidden = true;

		// Modern overlays (Charms Bar + Metro Clock, Action Center, Quick Settings, Search Flyout).
		this.charmsEl = null;
		this.metroClockEl = null;
		this.metroClockTimeEl = null;
		this.metroClockDateEl = null;
		this.actionCenterEl = null;
		this.quickSettingsEl = null;
		this.searchFlyoutEl = null;
		this.searchInputEl = null;
		this.activeSearchResultsEl = null;
		this.win11SearchFlyoutEl = null;
		this.win11WidgetsFlyoutEl = null;
		this.clockDateEl = null;

		const overlays: HTMLElement[] = [];
		if (theme.chromeStyle === 'metro81' && theme.metro81) {
			const { charms, metroClock } = this.buildCharmsOverlay(theme.metro81);
			overlays.push(charms, metroClock);
		}
		if (theme.chromeStyle === 'fluent10' && theme.fluent10) {
			const searchFlyout = this.buildWin10SearchFlyout(theme);
			const actionCenter = this.buildActionCenterOverlay(theme.fluent10);
			overlays.push(searchFlyout, actionCenter);
		}
		if (theme.chromeStyle === 'mica11' && theme.mica11) {
			const quickSettings = this.buildQuickSettingsOverlay(theme.mica11);
			const win11Search = this.buildWin11SearchOverlay(theme, theme.mica11);
			const win11Widgets = this.buildWin11WidgetsOverlay(theme);
			overlays.push(quickSettings, win11Search, win11Widgets);
		}

		// Taskbar.
		const taskbar = document.createElement('div');
		taskbar.className = 'w32-kdesk-taskbar';

		const startBtn = document.createElement('button');
		startBtn.type = 'button';
		startBtn.className = 'w32-kdesk-startbtn';
		startBtn.dataset.role = 'start-trigger';
		startBtn.setAttribute('aria-label', 'Start');
		startBtn.setAttribute('aria-haspopup', 'true');
		startBtn.setAttribute('aria-expanded', 'false');

		if (theme.chromeStyle === 'aero7') {
			startBtn.classList.add('w32-kdesk-startbtn--orb');
			startBtn.appendChild(createIconImg(modernBrandIcon('win7-orb'), 'w32-kdesk-orb-img', 'Start'));
		} else if (theme.chromeStyle === 'metro81') {
			startBtn.classList.add('w32-kdesk-startbtn--metro');
			startBtn.appendChild(createIconImg(modernBrandIcon('win8-flag'), 'w32-kdesk-brand-img', 'Start'));
		} else if (theme.chromeStyle === 'fluent10') {
			startBtn.classList.add('w32-kdesk-startbtn--fluent10');
			startBtn.appendChild(createIconImg(modernBrandIcon('win10-flag'), 'w32-kdesk-brand-img', 'Start'));
		} else if (theme.chromeStyle === 'mica11') {
			startBtn.classList.add('w32-kdesk-startbtn--mica11');
			startBtn.appendChild(createIconImg(modernBrandIcon('win11-logo'), 'w32-kdesk-brand-img', 'Start'));
		} else {
			const startIcon = createIconImg(getWindowsEraIcon(this.profile, 'start-flag'), 'w32-kdesk-startbtn-icon');
			const startLabel = document.createElement('span');
			startLabel.className = 'w32-kdesk-startbtn-label';
			startLabel.textContent = theme.startButtonText;
			startBtn.append(startIcon, startLabel);
		}

		bindInstantActivate(startBtn, (ev) => {
			if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
			this.toggleStartMenu();
		});

		const tasks = document.createElement('div');
		tasks.className = 'w32-kdesk-tasks';

		if (theme.chromeStyle === 'mica11') {
			const leftSpacer = document.createElement('div');
			leftSpacer.className = 'w32-kdesk-win11-left';

			const centerDock = document.createElement('div');
			centerDock.className = 'w32-kdesk-win11-center';
			centerDock.appendChild(startBtn);

			// Search pill (WebView2 Search Flyout)
			const searchPill = document.createElement('button');
			searchPill.type = 'button';
			searchPill.className = 'w32-kdesk-win11-searchpill';
			searchPill.dataset.role = 'win11-search-trigger';
			searchPill.append(
				createIconImg(realCommonIcon('search'), 'w32-kdesk-fluent-icon', ''),
				Object.assign(document.createElement('span'), { textContent: 'Search' }),
			);
			bindInstantActivate(searchPill, (ev) => {
				if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
				this.toggleWin11Search();
			});
			centerDock.appendChild(searchPill);

			// Task View
			const taskViewBtn = document.createElement('button');
			taskViewBtn.type = 'button';
			taskViewBtn.className = 'w32-kdesk-superbar-btn';
			taskViewBtn.title = 'Task View';
			taskViewBtn.appendChild(
				createIconImg(realCommonIcon('task-view'), 'w32-kdesk-fluent-icon', 'Task View'),
			);
			bindInstantActivate(taskViewBtn, () => this.launchApp('win2k-taskmgr'));
			centerDock.appendChild(taskViewBtn);

			// Widgets (WebView2 Widgets Board)
			const widgetsBtn = document.createElement('button');
			widgetsBtn.type = 'button';
			widgetsBtn.className = 'w32-kdesk-superbar-btn';
			widgetsBtn.dataset.role = 'win11-widgets-trigger';
			widgetsBtn.title = 'Widgets';
			widgetsBtn.appendChild(createIconImg(modernFluentIcon('grid'), 'w32-kdesk-fluent-icon', 'Widgets'));
			bindInstantActivate(widgetsBtn, (ev) => {
				if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
				this.toggleWin11Widgets();
			});
			centerDock.appendChild(widgetsBtn);

			// Pinned apps (File Explorer, Supermium, Terminal)
			if (theme.pinnedTaskbarApps) {
				for (const item of theme.pinnedTaskbarApps) {
					const pBtn = document.createElement('button');
					pBtn.type = 'button';
					pBtn.className = 'w32-kdesk-superbar-btn';
					pBtn.title = item.label;
					pBtn.appendChild(createIconImg(item.iconUrl, 'w32-kdesk-superbar-icon', item.label));
					bindInstantActivate(pBtn, () => this.launchApp(item.appId));
					centerDock.appendChild(pBtn);
				}
			}

			centerDock.appendChild(tasks);
			taskbar.append(leftSpacer, centerDock);
		} else {
			taskbar.appendChild(startBtn);

			// Windows 10 interactive search box + Task View button
			if (theme.chromeStyle === 'fluent10' && theme.fluent10) {
				const searchWrap = document.createElement('div');
				searchWrap.className = 'w32-kdesk-win10-search';

				const searchIcon = createIconImg(realCommonIcon('search'), 'w32-kdesk-win10-search-icon');
				const searchInput = document.createElement('input');
				searchInput.type = 'search';
				searchInput.className = 'w32-kdesk-win10-search-input';
				searchInput.placeholder = theme.fluent10.searchPlaceholder;
				searchInput.setAttribute('aria-label', theme.fluent10.searchPlaceholder);

				searchInput.addEventListener('focus', () => {
					this.closeStartMenu();
					this.closeActionCenter();
					if (this.searchFlyoutEl) {
						this.searchFlyoutEl.hidden = false;
						this.renderSearchResultsInto(this.activeSearchResultsEl, searchInput.value);
					}
				});
				searchInput.addEventListener('input', () => {
					if (this.searchFlyoutEl) {
						this.searchFlyoutEl.hidden = false;
						this.renderSearchResultsInto(this.activeSearchResultsEl, searchInput.value);
					}
				});
				searchInput.addEventListener('keydown', (ev) => {
					if (ev.key === 'Enter') {
						const matches = searchKernelStartApps(this._theme, searchInput.value);
						if (matches[0]?.appId) {
							this.launchApp(matches[0].appId);
							searchInput.value = '';
						} else if (matches[0]?.action) {
							this.handleMenuAction(matches[0].action);
							searchInput.value = '';
						}
					}
				});

				this.searchInputEl = searchInput;
				searchWrap.append(searchIcon, searchInput);
				taskbar.appendChild(searchWrap);

				const taskViewBtn = document.createElement('button');
				taskViewBtn.type = 'button';
				taskViewBtn.className = 'w32-kdesk-superbar-btn';
				taskViewBtn.title = 'Task View';
				taskViewBtn.appendChild(
					createIconImg(modernFluentIcon('window-multiple'), 'w32-kdesk-fluent-icon', 'Task View'),
				);
				bindInstantActivate(taskViewBtn, () => this.launchApp('win2k-taskmgr'));
				taskbar.appendChild(taskViewBtn);
			}

			// Classic Quick Launch
			if (theme.hasQuickLaunch && theme.quickLaunch.length > 0) {
				const ql = document.createElement('div');
				ql.className = 'w32-kdesk-quicklaunch';
				for (const item of theme.quickLaunch) {
					const qBtn = document.createElement('button');
					qBtn.type = 'button';
					qBtn.className = 'w32-kdesk-qlbtn';
					qBtn.title = item.label;
					qBtn.appendChild(createIconImg(item.iconUrl, '', item.label));
					bindInstantActivate(qBtn, () => this.launchApp(item.appId));
					ql.appendChild(qBtn);
				}
				taskbar.appendChild(ql);
			}

			// Modern Superbar / Pinned Taskbar Icons (Win 7 / Win 8.1 / Win 10)
			if (theme.pinnedTaskbarApps && theme.pinnedTaskbarApps.length > 0) {
				const pinned = document.createElement('div');
				pinned.className = 'w32-kdesk-superbar';
				for (const item of theme.pinnedTaskbarApps) {
					const pBtn = document.createElement('button');
					pBtn.type = 'button';
					pBtn.className = 'w32-kdesk-superbar-btn';
					pBtn.title = item.label;
					pBtn.appendChild(createIconImg(item.iconUrl, 'w32-kdesk-superbar-icon', item.label));
					bindInstantActivate(pBtn, () => this.launchApp(item.appId));
					pinned.appendChild(pBtn);
				}
				taskbar.appendChild(pinned);
			}

			taskbar.appendChild(tasks);
		}

		// System tray: clean clock only (no invented hardware badge or seamless button).
		const tray = document.createElement('div');
		tray.className = 'w32-kdesk-tray';

		const clockWrap = document.createElement('div');
		clockWrap.className = isModernChrome(theme.chromeStyle)
			? 'w32-kdesk-clock-stack'
			: 'w32-kdesk-clock-inline';

		const clock = document.createElement('span');
		clock.className = 'w32-kdesk-clock';
		clockWrap.appendChild(clock);

		if (isModernChrome(theme.chromeStyle)) {
			const clockDate = document.createElement('span');
			clockDate.className = 'w32-kdesk-clock-date';
			clockWrap.appendChild(clockDate);
			this.clockDateEl = clockDate;
		}
		tray.appendChild(clockWrap);

		taskbar.appendChild(tray);

		// Aero Peek / Show Desktop sliver (Win 7 / Win 10 / Win 11).
		if (
			theme.chromeStyle === 'aero7' ||
			theme.chromeStyle === 'fluent10' ||
			theme.chromeStyle === 'mica11'
		) {
			const peek = document.createElement('button');
			peek.type = 'button';
			peek.className =
				theme.chromeStyle === 'aero7'
					? 'w32-kdesk-peek w32-kdesk-peek--aero7'
					: 'w32-kdesk-peek w32-kdesk-peek--sliver';
			peek.dataset.role = 'aero-peek';
			peek.title = theme.chromeStyle === 'aero7' ? 'Show desktop (Aero Peek)' : 'Show desktop';
			peek.setAttribute('aria-label', 'Show desktop');
			peek.addEventListener('mouseenter', () => {
				if (theme.chromeStyle === 'aero7') this.setAeroPeek(true);
			});
			peek.addEventListener('mouseleave', () => {
				if (theme.chromeStyle === 'aero7') this.setAeroPeek(false);
			});
			bindInstantActivate(peek, (ev) => {
				if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
				this.toggleShowDesktop();
			});
			taskbar.appendChild(peek);
		}

		const windowLayer = document.createElement('div');
		windowLayer.className = 'w32-kdesk-windows';
		this.windowLayerEl = windowLayer;
		this.dwm.setContainer(windowLayer);
		surface.appendChild(windowLayer);

		const ctxMenu = document.createElement('div');
		ctxMenu.className = 'w32-kdesk-ctxmenu';
		ctxMenu.hidden = true;
		surface.appendChild(ctxMenu);
		this.contextMenuEl = ctxMenu;

		const toast = document.createElement('div');
		toast.className = 'w32-kdesk-toast';
		toast.hidden = true;
		surface.appendChild(toast);
		this.toastEl = toast;

		// Compact floating top-center hover exit pill for Seamless / Immersive Mode
		const seamlessPillWrap = document.createElement('div');
		seamlessPillWrap.className = 'w32-kdesk-seamless-pill-wrap';
		seamlessPillWrap.hidden = !this.seamlessMode;

		const seamlessPill = document.createElement('div');
		seamlessPill.className = 'w32-kdesk-seamless-pill';

		const seamlessPillLabel = document.createElement('span');
		seamlessPillLabel.className = 'w32-kdesk-seamless-pill-label';
		seamlessPillLabel.textContent = `${theme.shortTitle} Seamless`;

		const seamlessExitBtn = document.createElement('button');
		seamlessExitBtn.type = 'button';
		seamlessExitBtn.className = 'w32-kdesk-seamless-pill-btn';
		seamlessExitBtn.textContent = 'Exit Seamless Mode (Host+L)';
		seamlessExitBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.setSeamlessMode(false);
		});

		seamlessPill.append(seamlessPillLabel, seamlessExitBtn);
		seamlessPillWrap.appendChild(seamlessPill);
		this.seamlessPillWrapEl = seamlessPillWrap;

		const cursorStyle = document.createElement('style');
		cursorStyle.setAttribute('data-role', 'host-cursor-offload');
		cursorStyle.textContent = this.hostOffload.cursor.generateEraStylesheet();
		this.cursorStyleEl = cursorStyle;
		root.setAttribute('data-vibe-era', this.hostOffload.cursor.getEra());
		root.setAttribute('data-vibe-cursor', this.hostOffload.cursor.getTelemetry().activeCursor);

		root.append(this.wallpaperLayer.element, surface, startMenu, ...overlays, seamlessPillWrap, taskbar, cursorStyle);

		this.container.innerHTML = '';
		this.container.appendChild(root);

		this.rootEl = root;
		this.surfaceEl = surface;
		this.iconsEl = iconsGrid;
		this.marqueeEl = marquee;
		this.dialogHostEl = dialogHost;
		startMenu.setAttribute('data-open', 'false');
		this.startMenuEl = startMenu;
		this.startButtonEl = startBtn;
		this.tasksEl = tasks;
		this.hwBadgeEl = null;
		this.clockEl = clock;

		if (this.activeThemeParsed) {
			applyCustomWindowsTheme(root, this.activeThemeParsed, this.activeMsstylesParsed ?? undefined);
		}
		for (const entry of this.framedWindows.values()) {
			this.dwm.renderWindowFrame(entry.surface, resolveDwmStyleProfile(theme.profile));
		}

		this.updateHardwareBadge();
		this.updateClock(true);
		this.renderTasks();
		this.applySeamlessVisualState();
		this.winlogon.mountOverlay(root);
	}

	private preDecodeMenuIcons(root: HTMLElement): void {
		if (typeof root.querySelectorAll !== 'function') return;
		for (const node of root.querySelectorAll('img')) {
			const img = node as HTMLImageElement;
			if (typeof img.decode === 'function') {
				img.decode().catch(() => {});
			}
		}
	}

	private buildStartMenuElement(theme: KernelOsTheme): HTMLDivElement {
		const menu = document.createElement('div');
		menu.setAttribute('role', 'menu');

		if (theme.startMenuLayout === 'aero7' && theme.aero7) {
			const out = this.buildAero7StartMenu(menu, theme, theme.aero7);
			this.preDecodeMenuIcons(out);
			return out;
		}
		if (theme.startMenuLayout === 'metro81' && theme.metro81) {
			const out = this.buildMetro81StartScreen(menu, theme.metro81);
			this.preDecodeMenuIcons(out);
			return out;
		}
		if (theme.startMenuLayout === 'fluent10' && theme.fluent10) {
			const out = this.buildFluent10StartMenu(menu, theme, theme.fluent10);
			this.preDecodeMenuIcons(out);
			return out;
		}
		if (theme.startMenuLayout === 'mica11' && theme.mica11) {
			const out = this.buildMica11StartMenu(menu, theme, theme.mica11);
			this.preDecodeMenuIcons(out);
			return out;
		}

		menu.className =
			theme.startMenuLayout === 'xpTwoColumn'
				? 'w32-kdesk-startmenu w32-kdesk-startmenu--xp'
				: 'w32-kdesk-startmenu w32-kdesk-startmenu--classic';

		if (theme.startMenuLayout === 'xpTwoColumn') {
			const header = document.createElement('div');
			header.className = 'w32-kdesk-xp-header';

			const avatar = createIconImg(xpIcon('system-users.png'), 'w32-kdesk-xp-avatar');
			const userSpan = document.createElement('span');
			userSpan.className = 'w32-kdesk-xp-user';
			userSpan.textContent = this.userName;
			header.append(avatar, userSpan);

			const body = document.createElement('div');
			body.className = 'w32-kdesk-xp-body';

			const leftCol = document.createElement('div');
			leftCol.className = 'w32-kdesk-xp-left';
			this.appendMenuEntries(leftCol, theme.xpPinnedApps ?? theme.startMenu);

			const rightCol = document.createElement('div');
			rightCol.className = 'w32-kdesk-xp-right';
			this.appendMenuEntries(rightCol, theme.xpPlaces ?? []);

			body.append(leftCol, rightCol);

			const footer = document.createElement('div');
			footer.className = 'w32-kdesk-xp-footer';

			const logOffBtn = document.createElement('button');
			logOffBtn.type = 'button';
			logOffBtn.className = 'w32-kdesk-xp-footerbtn';
			logOffBtn.innerHTML = `<img src="${xpIcon('system-log-out.png')}" alt="" /><span>Log Off</span>`;
			logOffBtn.addEventListener('click', () => this.handleMenuAction('logoff'));

			const shutBtn = document.createElement('button');
			shutBtn.type = 'button';
			shutBtn.className = 'w32-kdesk-xp-footerbtn';
			shutBtn.innerHTML = `<img src="${xpIcon('system-shutdown.png')}" alt="" /><span>Turn Off Computer</span>`;
			shutBtn.addEventListener('click', () => this.handleMenuAction('shutdown'));

			footer.append(logOffBtn, shutBtn);
			menu.append(header, body, footer);
			this.preDecodeMenuIcons(menu);
			return menu;
		}

		// Classic 95 / 98 / ME / NT4 / 2000 layout with vertical side banner.
		const banner = document.createElement('div');
		banner.className = 'w32-kdesk-classic-banner';
		const bannerText = document.createElement('span');
		bannerText.className = 'w32-kdesk-classic-banner-text';
		bannerText.textContent = theme.startBannerText;
		banner.appendChild(bannerText);

		const list = document.createElement('div');
		list.className = 'w32-kdesk-classic-list';
		this.appendMenuEntries(list, theme.startMenu);

		menu.append(banner, list);
		this.preDecodeMenuIcons(menu);
		return menu;
	}

	private buildAero7StartMenu(
		menu: HTMLDivElement,
		theme: KernelOsTheme,
		cfg: KernelAero7Config,
	): HTMLDivElement {
		menu.className = 'w32-kdesk-startmenu w32-kdesk-startmenu--aero7';

		const leftCol = document.createElement('div');
		leftCol.className = 'w32-kdesk-aero7-left';

		const appsPane = document.createElement('div');
		appsPane.className = 'w32-kdesk-aero7-apps';
		this.appendMenuEntries(appsPane, cfg.pinnedApps);

		const searchWrap = document.createElement('div');
		searchWrap.className = 'w32-kdesk-aero7-search';
		const searchInput = document.createElement('input');
		searchInput.type = 'search';
		searchInput.className = 'w32-kdesk-aero7-search-input';
		searchInput.placeholder = cfg.searchPlaceholder;
		searchInput.setAttribute('aria-label', cfg.searchPlaceholder);
		const searchIcon = createIconImg(modernFluentIcon('search'), 'w32-kdesk-aero7-search-icon');

		searchInput.addEventListener('input', () => {
			const q = searchInput.value.trim();
			appsPane.innerHTML = '';
			if (!q) {
				this.appendMenuEntries(appsPane, cfg.pinnedApps);
			} else {
				const matches = searchKernelStartApps(theme, q);
				if (matches.length === 0) {
					const empty = document.createElement('div');
					empty.className = 'w32-kdesk-search-empty';
					empty.textContent = 'No items match your search.';
					appsPane.appendChild(empty);
				} else {
					this.appendMenuEntries(appsPane, matches.slice(0, 10));
				}
			}
		});

		searchWrap.append(searchInput, searchIcon);
		leftCol.append(appsPane, searchWrap);

		const rightCol = document.createElement('div');
		rightCol.className = 'w32-kdesk-aero7-right';

		const avatarFrame = document.createElement('div');
		avatarFrame.className = 'w32-kdesk-aero7-avatar';
		avatarFrame.appendChild(createIconImg(modernColorIcon('person'), 'w32-kdesk-aero7-avatar-img'));

		const placesList = document.createElement('div');
		placesList.className = 'w32-kdesk-aero7-places';
		const placesWithUser: KernelStartMenuEntry[] = [
			...cfg.places.map((p, idx) => (idx === 0 ? { ...p, label: this.userName } : p)),
			{
				id: 'aero7-load-theme',
				label: 'Load Custom Theme...',
				action: 'load-theme',
				iconUrl: modernColorIcon('settings'),
				separatorBefore: true,
			},
		];
		this.appendMenuEntries(placesList, placesWithUser);

		// Shut down split button
		const powerWrap = document.createElement('div');
		powerWrap.className = 'w32-kdesk-aero7-power';

		const shutBtn = document.createElement('button');
		shutBtn.type = 'button';
		shutBtn.className = 'w32-kdesk-aero7-shutbtn';
		shutBtn.textContent = cfg.shutdownLabel;
		shutBtn.addEventListener('click', () => this.handleMenuAction('shutdown'));

		const splitBtn = document.createElement('button');
		splitBtn.type = 'button';
		splitBtn.className = 'w32-kdesk-aero7-splitbtn';
		splitBtn.title = 'More power options';
		splitBtn.textContent = '>';

		const powerPopup = document.createElement('div');
		powerPopup.className = 'w32-kdesk-aero7-powermenu';
		powerPopup.hidden = true;
		for (const item of [
			{ label: 'Lock', action: 'lock' as const },
			{ label: 'Log off', action: 'logoff' as const },
			{ label: 'Restart', action: 'shutdown' as const },
			{ label: 'Shut down', action: 'shutdown' as const },
		]) {
			const opt = document.createElement('button');
			opt.type = 'button';
			opt.className = 'w32-kdesk-menuitem';
			opt.textContent = item.label;
			opt.addEventListener('click', () => {
				powerPopup.hidden = true;
				this.handleMenuAction(item.action);
			});
			powerPopup.appendChild(opt);
		}
		splitBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			powerPopup.hidden = !powerPopup.hidden;
		});

		powerWrap.append(shutBtn, splitBtn, powerPopup);
		rightCol.append(avatarFrame, placesList, powerWrap);

		menu.append(leftCol, rightCol);
		return menu;
	}

	private buildMetro81StartScreen(
		menu: HTMLDivElement,
		cfg: KernelMetro81Config,
	): HTMLDivElement {
		menu.className = 'w32-kdesk-startmenu w32-kdesk-startmenu--metro81';

		const header = document.createElement('div');
		header.className = 'w32-kdesk-metro81-header';

		const title = document.createElement('div');
		title.className = 'w32-kdesk-metro81-title';
		title.textContent = 'Start';

		const userBox = document.createElement('div');
		userBox.className = 'w32-kdesk-metro81-user';
		const userNameEl = document.createElement('span');
		userNameEl.textContent = this.userName;
		const userImg = createIconImg(modernColorIcon('person'), 'w32-kdesk-metro81-avatar');
		const powerBtn = document.createElement('button');
		powerBtn.type = 'button';
		powerBtn.className = 'w32-kdesk-metro81-power';
		powerBtn.title = 'Power';
		powerBtn.appendChild(createIconImg(modernFluentIcon('power'), 'w32-kdesk-fluent-icon', 'Power'));
		powerBtn.addEventListener('click', () => this.handleMenuAction('shutdown'));
		userBox.append(userNameEl, userImg, powerBtn);

		header.append(title, userBox);

		const grid = document.createElement('div');
		grid.className = 'w32-kdesk-metro81-grid';

		for (const tile of cfg.tiles) {
			const tileBtn = document.createElement('button');
			tileBtn.type = 'button';
			tileBtn.className = `w32-kdesk-metro-tile w32-kdesk-metro-tile--${tile.size}`;
			tileBtn.style.backgroundColor = tile.color;
			tileBtn.dataset.tileId = tile.id;

			const icon = createIconImg(tile.iconUrl, 'w32-kdesk-metro-tile-icon');
			const label = document.createElement('span');
			label.className = 'w32-kdesk-metro-tile-label';
			label.textContent = tile.label;
			tileBtn.append(icon, label);

			if (tile.subtitle) {
				const sub = document.createElement('span');
				sub.className = 'w32-kdesk-metro-tile-sub';
				sub.textContent = tile.subtitle;
				tileBtn.appendChild(sub);
			}

			tileBtn.addEventListener('click', () => {
				if (tile.action === 'desktop') {
					this.closeStartMenu();
				} else if (tile.action) {
					this.handleMenuAction(tile.action);
				} else if (tile.appId) {
					this.launchApp(tile.appId);
				}
			});
			grid.appendChild(tileBtn);
		}

		const allAppsList = document.createElement('div');
		allAppsList.className = 'w32-kdesk-metro81-allapps';
		allAppsList.hidden = true;
		const entries = collectSearchableEntries(this.theme);
		let lastLetter = '';
		for (const entry of entries) {
			const letter = (entry.label[0] ?? '#').toUpperCase();
			if (letter !== lastLetter) {
				lastLetter = letter;
				const alpha = document.createElement('div');
				alpha.className = 'w32-kdesk-win10-alpha';
				alpha.textContent = letter;
				allAppsList.appendChild(alpha);
			}
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-menuitem';
			if (entry.iconUrl) {
				btn.appendChild(createIconImg(entry.iconUrl, 'w32-kdesk-menuitem-icon'));
			}
			const lbl = document.createElement('span');
			lbl.className = 'w32-kdesk-menuitem-label';
			lbl.textContent = entry.label;
			btn.appendChild(lbl);
			btn.addEventListener('click', () => {
				if (entry.action) this.handleMenuAction(entry.action);
				else if (entry.appId) this.launchApp(entry.appId);
			});
			allAppsList.appendChild(btn);
		}

		const toggleBar = document.createElement('div');
		toggleBar.className = 'w32-kdesk-metro81-footer';
		const allAppsToggle = document.createElement('button');
		allAppsToggle.type = 'button';
		allAppsToggle.className = 'w32-kdesk-metro81-allapps-toggle';
		allAppsToggle.setAttribute('aria-pressed', 'false');
		allAppsToggle.textContent = 'All apps';
		allAppsToggle.addEventListener('click', () => {
			const showingAll = allAppsList.hidden;
			grid.hidden = showingAll;
			allAppsList.hidden = !showingAll;
			allAppsToggle.setAttribute('aria-pressed', String(showingAll));
			allAppsToggle.textContent = showingAll ? 'Start' : 'All apps';
			title.textContent = showingAll ? 'Apps' : 'Start';
		});
		toggleBar.appendChild(allAppsToggle);

		menu.append(header, grid, allAppsList, toggleBar);
		return menu;
	}

	private buildCharmsOverlay(cfg: KernelMetro81Config): {
		charms: HTMLDivElement;
		metroClock: HTMLDivElement;
	} {
		const charms = document.createElement('div');
		charms.className = 'w32-kdesk-charms';
		charms.hidden = true;

		const charmIcons: Record<string, string> = {
			Search: modernFluentIcon('search'),
			Share: modernColorIcon('globe'),
			Start: modernBrandIcon('win8-flag'),
			Devices: modernColorIcon('computer'),
			Settings: modernFluentIcon('settings'),
		};

		for (const name of cfg.charms) {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-charm-btn';
			btn.dataset.charm = name.toLowerCase();
			btn.append(
				createIconImg(charmIcons[name] ?? modernColorIcon('apps'), 'w32-kdesk-charm-icon'),
				Object.assign(document.createElement('span'), { textContent: name }),
			);
			btn.addEventListener('click', () => {
				this.closeCharmsBar();
				if (name === 'Start') {
					this.toggleStartMenu();
				} else if (name === 'Search') {
					this.showRunDialog();
				} else if (name === 'Settings') {
					this.launchApp('settings');
				} else if (name === 'Devices') {
					this.launchApp('winxp-dxdiag');
				} else if (name === 'Share') {
					this.showHelpDialog();
				}
			});
			charms.appendChild(btn);
		}

		const metroClock = document.createElement('div');
		metroClock.className = 'w32-kdesk-metro-clock';
		metroClock.hidden = true;

		const timeEl = document.createElement('div');
		timeEl.className = 'w32-kdesk-metro-clock-time';
		const dateEl = document.createElement('div');
		dateEl.className = 'w32-kdesk-metro-clock-date';
		metroClock.append(timeEl, dateEl);

		this.charmsEl = charms;
		this.metroClockEl = metroClock;
		this.metroClockTimeEl = timeEl;
		this.metroClockDateEl = dateEl;
		return { charms, metroClock };
	}

	private buildFluent10StartMenu(
		menu: HTMLDivElement,
		theme: KernelOsTheme,
		cfg: KernelFluent10Config,
	): HTMLDivElement {
		menu.className = 'w32-kdesk-startmenu w32-kdesk-startmenu--fluent10';

		// Left slim rail (User, Documents, Pictures, Settings, Power)
		const rail = document.createElement('div');
		rail.className = 'w32-kdesk-win10-rail';
		const railItems: Array<{ label: string; icon: string; onClick: () => void }> = [
			{
				label: this.userName,
				icon: modernFluentIcon('person'),
				onClick: () => this.launchApp('winxp-explorer'),
			},
			{
				label: 'Documents',
				icon: modernColorIcon('document'),
				onClick: () => this.launchApp('winxp-explorer'),
			},
			{
				label: 'Pictures',
				icon: modernColorIcon('image'),
				onClick: () => this.launchApp('winxp-mspaint'),
			},
			{
				label: 'Settings',
				icon: modernFluentIcon('settings'),
				onClick: () => this.launchApp('win2k-regedit'),
			},
			{
				label: 'Power',
				icon: modernFluentIcon('power'),
				onClick: () => this.handleMenuAction('shutdown'),
			},
		];
		for (const item of railItems) {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-win10-rail-btn';
			btn.title = item.label;
			btn.appendChild(createIconImg(item.icon, 'w32-kdesk-fluent-icon', item.label));
			btn.addEventListener('click', item.onClick);
			rail.appendChild(btn);
		}

		// Middle alphabetical All Apps list
		const allApps = document.createElement('div');
		allApps.className = 'w32-kdesk-win10-allapps';
		const entries = collectSearchableEntries(theme);
		let lastLetter = '';
		for (const entry of entries) {
			const letter = (entry.label[0] ?? '#').toUpperCase();
			if (letter !== lastLetter) {
				lastLetter = letter;
				const header = document.createElement('div');
				header.className = 'w32-kdesk-win10-alpha';
				header.textContent = letter;
				allApps.appendChild(header);
			}
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-menuitem';
			if (entry.iconUrl) {
				btn.appendChild(createIconImg(entry.iconUrl, 'w32-kdesk-menuitem-icon'));
			}
			const lbl = document.createElement('span');
			lbl.className = 'w32-kdesk-menuitem-label';
			lbl.textContent = entry.label;
			btn.appendChild(lbl);
			btn.addEventListener('click', () => {
				if (entry.action) this.handleMenuAction(entry.action);
				else if (entry.appId) this.launchApp(entry.appId);
			});
			allApps.appendChild(btn);
		}

		// Right Live Tiles grid (Productivity & Explore groups)
		const tilesCol = document.createElement('div');
		tilesCol.className = 'w32-kdesk-win10-tiles';
		for (const group of cfg.tileGroups) {
			const groupEl = document.createElement('div');
			groupEl.className = 'w32-kdesk-win10-tilegroup';
			const heading = document.createElement('div');
			heading.className = 'w32-kdesk-win10-tilegroup-title';
			heading.textContent = group.title;
			groupEl.appendChild(heading);

			const grid = document.createElement('div');
			grid.className = 'w32-kdesk-win10-tilegrid';
			for (const tile of group.tiles) {
				const tileBtn = document.createElement('button');
				tileBtn.type = 'button';
				tileBtn.className = `w32-kdesk-win10-tile w32-kdesk-win10-tile--${tile.size}`;
				tileBtn.style.backgroundColor = tile.color;
				tileBtn.append(
					createIconImg(tile.iconUrl, 'w32-kdesk-win10-tile-icon'),
					Object.assign(document.createElement('span'), {
						className: 'w32-kdesk-win10-tile-label',
						textContent: tile.label,
					}),
				);
				tileBtn.addEventListener('click', () => {
					if (tile.appId) this.launchApp(tile.appId);
				});
				grid.appendChild(tileBtn);
			}
			groupEl.appendChild(grid);
			tilesCol.appendChild(groupEl);
		}

		menu.append(rail, allApps, tilesCol);
		return menu;
	}

	private buildWin10SearchFlyout(theme: KernelOsTheme): HTMLDivElement {
		const flyout = document.createElement('div');
		flyout.className = 'w32-kdesk-search-flyout';
		flyout.hidden = true;

		const header = document.createElement('div');
		header.className = 'w32-kdesk-search-flyout-header';
		header.textContent = 'Best match';

		const list = document.createElement('div');
		list.className = 'w32-kdesk-search-flyout-list';

		flyout.append(header, list);
		this.searchFlyoutEl = flyout;
		this.activeSearchResultsEl = list;
		this.renderSearchResultsInto(list, '', theme);
		return flyout;
	}

	private renderSearchResultsInto(
		container: HTMLDivElement | null,
		query: string,
		themeOverride?: KernelOsTheme,
	): void {
		if (!container) return;
		const theme = themeOverride ?? this._theme;
		const matches = searchKernelStartApps(theme, query).slice(0, 8);
		container.innerHTML = '';
		if (matches.length === 0) {
			const empty = document.createElement('div');
			empty.className = 'w32-kdesk-search-empty';
			empty.textContent = 'No apps found.';
			container.appendChild(empty);
			return;
		}
		for (const entry of matches) {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-menuitem';
			if (entry.iconUrl) {
				btn.appendChild(createIconImg(entry.iconUrl, 'w32-kdesk-menuitem-icon'));
			}
			const lbl = document.createElement('span');
			lbl.className = 'w32-kdesk-menuitem-label';
			lbl.textContent = entry.label;
			btn.appendChild(lbl);
			btn.addEventListener('click', () => {
				if (entry.action) this.handleMenuAction(entry.action);
				else if (entry.appId) this.launchApp(entry.appId);
			});
			container.appendChild(btn);
		}
	}

	private buildActionCenterOverlay(cfg: KernelFluent10Config): HTMLDivElement {
		const panel = document.createElement('div');
		panel.className = 'w32-kdesk-actioncenter';
		panel.hidden = true;

		const header = document.createElement('div');
		header.className = 'w32-kdesk-ac-header';
		header.textContent = 'Action Center';

		const notes = document.createElement('div');
		notes.className = 'w32-kdesk-ac-notes';
		notes.textContent = 'No new notifications';

		const qaGrid = document.createElement('div');
		qaGrid.className = 'w32-kdesk-ac-grid';

		for (const name of cfg.quickActions) {
			const tile = document.createElement('button');
			tile.type = 'button';
			tile.className = 'w32-kdesk-ac-tile';
			if (name === 'Network') tile.classList.add('is-active');
			tile.textContent = name;
			tile.addEventListener('click', () => {
				if (name === 'All settings') {
					this.launchApp('win2k-regedit');
				} else {
					tile.classList.toggle('is-active');
				}
			});
			qaGrid.appendChild(tile);
		}

		panel.append(header, notes, qaGrid);
		this.actionCenterEl = panel;
		return panel;
	}

	private teardownWin11WebViews(): void {
		if (this.win11Wv2Host) {
			for (const controllerId of this.win11Wv2Controllers) {
				this.win11Wv2Host.close(controllerId);
			}
		}
		this.win11Wv2Controllers = [];
		this.win11Wv2Containers.clear();
		this.win11Wv2Host = null;
		this.win11SearchMounted = false;
		this.win11WidgetsMounted = false;
	}

	private handleWin11WebViewMessage(raw: string): void {
		if (this.disposed) return;
		try {
			const msg = JSON.parse(raw) as {
				type?: string;
				appId?: string;
				args?: string;
				action?: KernelStartMenuAction;
			};
			if (msg.type === 'launch' && typeof msg.appId === 'string' && msg.appId.length > 0) {
				this.launchApp(msg.appId, msg.args);
			} else if (msg.type === 'action' && msg.action) {
				this.handleMenuAction(msg.action);
			} else if (msg.type === 'close') {
				this.closeAllFlyouts();
			}
		} catch {
			// Ignore malformed WebView2 shell messages
		}
	}

	private mountWin11WebViewPanel(
		container: HTMLElement,
		controllerId: number,
		hwnd: number,
		width: number,
		height: number,
		html: string,
	): void {
		if (!this.win11Wv2Host) {
			this.win11Wv2Host = createStompWebView2Host({
				getHostContainer: (h) => this.win11Wv2Containers.get(h) ?? null,
				onWebMessageFromPage: (_cid, message) => this.handleWin11WebViewMessage(message),
			});
		}
		this.win11Wv2Containers.set(hwnd, container);
		this.win11Wv2Host.createSurface(
			controllerId,
			hwnd,
			{ left: 0, top: 0, right: width, bottom: height },
			true,
		);
		this.win11Wv2Host.setBackgroundColor?.(controllerId, { a: 0, r: 0, g: 0, b: 0 });
		this.win11Wv2Host.navigateToString(controllerId, html);
		this.win11Wv2Controllers.push(controllerId);

		const iframe = container.querySelector('iframe');
		if (iframe) {
			iframe.style.width = '100%';
			iframe.style.height = '100%';
			iframe.style.background = 'transparent';
			iframe.setAttribute('title', `Windows 11 WebView2 Surface ${controllerId}`);
		}
	}

	private buildWin11StartWebViewHtml(theme: KernelOsTheme, cfg: KernelMica11Config): string {
		const allApps = searchKernelStartApps(theme, '').map((a) => ({
			label: a.label,
			appId: a.appId ?? '',
			action: a.action ?? '',
			iconUrl: a.iconUrl ?? modernColorIcon('apps'),
		}));
		const pinned = cfg.pinnedApps.map((a) => ({
			label: a.label,
			appId: a.appId ?? '',
			action: a.action ?? '',
			iconUrl: a.iconUrl ?? modernColorIcon('apps'),
		}));
		const recommended = [
			{
				label: 'Windows Explorer (explorer.exe)',
				subtitle: 'Official Shell Explorer',
				appId: 'winxp-explorer',
				iconUrl: modernColorIcon('folder'),
			},
			...cfg.recommended.slice(0, 3),
		];
		const payload = JSON.stringify({
			placeholder: cfg.searchPlaceholder,
			userName: this.userName,
			pinned,
			allApps,
			recommended,
			icons: {
				search: modernFluentIcon('search'),
				person: modernColorIcon('person'),
				settings: modernFluentIcon('settings'),
				power: modernFluentIcon('power'),
			},
		}).replace(/<\//g, '<\\/');

		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 100%; height: 100%; overflow: hidden;
	background: transparent; color: #ffffff;
	font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif;
	font-size: 12px; user-select: none;
}
.shell { display: flex; flex-direction: column; width: 100%; height: 100%; }
.top { padding: 18px 22px 10px 22px; }
.search {
	display: flex; align-items: center; gap: 9px;
	padding: 8px 14px; border-radius: 20px;
	background: rgba(20, 20, 24, 0.86);
	border: 1px solid rgba(255, 255, 255, 0.14);
	border-bottom-color: rgba(96, 205, 255, 0.55);
}
.search img { width: 15px; height: 15px; filter: brightness(0) invert(1); opacity: 0.85; }
.search input {
	flex: 1; background: transparent; border: 0; outline: 0;
	color: #ffffff; font: inherit; font-size: 12.5px;
}
.search input::placeholder { color: rgba(255, 255, 255, 0.62); }
.body { flex: 1; overflow-y: auto; padding: 4px 22px 10px 22px; }
.sec-head {
	display: flex; align-items: center; justify-content: space-between;
	margin: 6px 0 8px 0;
}
.sec-title { font-size: 12px; font-weight: 600; color: rgba(255, 255, 255, 0.94); }
.pill-btn {
	border: 1px solid rgba(255, 255, 255, 0.12); background: rgba(255, 255, 255, 0.08);
	color: #ffffff; border-radius: 4px; padding: 3px 9px; font: inherit; font-size: 11px; cursor: pointer;
}
.pill-btn:hover { background: rgba(255, 255, 255, 0.14); }
.pinned { display: grid; grid-template-columns: repeat(6, 1fr); gap: 6px; margin-bottom: 14px; }
.app {
	display: flex; flex-direction: column; align-items: center; gap: 5px;
	padding: 8px 4px; border: 0; border-radius: 6px;
	background: transparent; color: #ffffff; font: inherit; font-size: 10.5px;
	cursor: pointer; text-align: center; transition: background 110ms ease;
}
.app:hover { background: rgba(255, 255, 255, 0.1); }
.app img { width: 28px; height: 28px; object-fit: contain; }
.app img.mono { filter: brightness(0) invert(1); }
.app span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rec { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
.rec-item {
	display: flex; align-items: center; gap: 10px;
	padding: 7px 9px; border: 0; border-radius: 6px;
	background: transparent; color: #ffffff; font: inherit;
	text-align: left; cursor: pointer; transition: background 110ms ease;
}
.rec-item:hover { background: rgba(255, 255, 255, 0.1); }
.rec-item img { width: 24px; height: 24px; flex-shrink: 0; }
.rec-item img.mono { filter: brightness(0) invert(1); }
.rec-meta { display: flex; flex-direction: column; min-width: 0; }
.rec-t { font-size: 11.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rec-s { font-size: 10px; color: rgba(255, 255, 255, 0.65); }
.footer {
	display: flex; align-items: center; justify-content: space-between;
	padding: 10px 22px; background: rgba(18, 18, 22, 0.68);
	border-top: 1px solid rgba(255, 255, 255, 0.1);
}
.fbtn {
	display: inline-flex; align-items: center; gap: 8px;
	padding: 5px 10px; border: 0; border-radius: 5px;
	background: transparent; color: #ffffff; font: inherit; cursor: pointer;
}
.fbtn:hover { background: rgba(255, 255, 255, 0.12); }
.fbtn img { width: 16px; height: 16px; }
.fbtn img.avatar { width: 24px; height: 24px; border-radius: 50%; }
.fbtn img.mono { filter: brightness(0) invert(1); }
.badge { font-size: 9.5px; color: rgba(96, 205, 255, 0.85); letter-spacing: 0.2px; }
</style>
</head>
<body>
<div class="shell">
	<div class="top">
		<div class="search">
			<img id="s-icon" alt="" />
			<input id="s-input" type="search" autocomplete="off" />
		</div>
	</div>
	<div class="body">
		<div class="sec-head">
			<span class="sec-title" id="pinned-title">Pinned</span>
			<button type="button" class="pill-btn" id="all-btn">All apps &gt;</button>
		</div>
		<div class="pinned" id="pinned-grid"></div>
		<div class="sec-head">
			<span class="sec-title">Recommended</span>
			<span class="badge">WebView2 132</span>
		</div>
		<div class="rec" id="rec-grid"></div>
	</div>
	<div class="footer">
		<button type="button" class="fbtn" id="user-btn">
			<img class="avatar" id="u-icon" alt="" />
			<span id="u-name"></span>
		</button>
		<button type="button" class="fbtn" id="theme-btn">
			<img class="mono" id="t-icon" alt="" />
			<span>Load Theme</span>
		</button>
		<button type="button" class="fbtn" id="power-btn" title="Power">
			<img class="mono" id="p-icon" alt="" />
		</button>
	</div>
</div>
<script>
(function() {
	var data = ${payload};
	var post = function(obj) {
		if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
			window.chrome.webview.postMessage(obj);
		}
	};
	var isMono = function(url) { return typeof url === 'string' && url.indexOf('/fluent/') !== -1; };
	document.getElementById('s-icon').src = data.icons.search;
	document.getElementById('u-icon').src = data.icons.person;
	document.getElementById('t-icon').src = data.icons.settings;
	document.getElementById('p-icon').src = data.icons.power;
	document.getElementById('u-name').textContent = data.userName;
	var input = document.getElementById('s-input');
	input.placeholder = data.placeholder;
	var grid = document.getElementById('pinned-grid');
	var pinnedTitle = document.getElementById('pinned-title');
	var showingAll = false;

	function renderApps(list) {
		grid.innerHTML = '';
		list.forEach(function(app) {
			var btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'app';
			var img = document.createElement('img');
			img.src = app.iconUrl;
			if (isMono(app.iconUrl)) img.className = 'mono';
			var sp = document.createElement('span');
			sp.textContent = app.label;
			btn.appendChild(img);
			btn.appendChild(sp);
			btn.addEventListener('click', function() {
				if (app.action) post({ type: 'action', action: app.action });
				else if (app.appId) post({ type: 'launch', appId: app.appId });
			});
			grid.appendChild(btn);
		});
	}

	var recGrid = document.getElementById('rec-grid');
	data.recommended.forEach(function(item) {
		var btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'rec-item';
		var img = document.createElement('img');
		img.src = item.iconUrl;
		if (isMono(item.iconUrl)) img.className = 'mono';
		var meta = document.createElement('span');
		meta.className = 'rec-meta';
		var t = document.createElement('span');
		t.className = 'rec-t';
		t.textContent = item.label;
		var s = document.createElement('span');
		s.className = 'rec-s';
		s.textContent = item.subtitle;
		meta.appendChild(t);
		meta.appendChild(s);
		btn.appendChild(img);
		btn.appendChild(meta);
		btn.addEventListener('click', function() { post({ type: 'launch', appId: item.appId }); });
		recGrid.appendChild(btn);
	});

	renderApps(data.pinned);

	document.getElementById('all-btn').addEventListener('click', function() {
		showingAll = !showingAll;
		this.textContent = showingAll ? '< Back' : 'All apps >';
		pinnedTitle.textContent = showingAll ? 'All apps' : 'Pinned';
		renderApps(showingAll ? data.allApps.slice(0, 18) : data.pinned);
	});

	input.addEventListener('input', function() {
		var q = input.value.trim().toLowerCase();
		if (!q) {
			pinnedTitle.textContent = showingAll ? 'All apps' : 'Pinned';
			renderApps(showingAll ? data.allApps.slice(0, 18) : data.pinned);
			return;
		}
		pinnedTitle.textContent = 'Search results';
		var matches = data.allApps.filter(function(a) {
			return a.label.toLowerCase().indexOf(q) !== -1 || a.appId.toLowerCase().indexOf(q) !== -1;
		});
		renderApps(matches.slice(0, 12));
	});
	input.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			var first = grid.querySelector('button.app');
			if (first) first.click();
		} else if (ev.key === 'Escape') {
			post({ type: 'close' });
		}
	});
	document.getElementById('user-btn').addEventListener('click', function() {
		post({ type: 'launch', appId: 'winxp-explorer' });
	});
	document.getElementById('theme-btn').addEventListener('click', function() {
		post({ type: 'action', action: 'load-theme' });
	});
	document.getElementById('power-btn').addEventListener('click', function() {
		post({ type: 'action', action: 'shutdown' });
	});
})();
</script>
</body>
</html>`;
	}

	private buildWin11SearchWebViewHtml(theme: KernelOsTheme, cfg: KernelMica11Config): string {
		const allApps = searchKernelStartApps(theme, '').map((a) => ({
			label: a.label,
			appId: a.appId ?? '',
			action: a.action ?? '',
			iconUrl: a.iconUrl ?? modernColorIcon('apps'),
		}));
		const topApps = [
			{ label: 'File Explorer', appId: 'winxp-explorer', iconUrl: realIcon('win11', 'explorer') },
			{ label: 'Terminal', appId: 'terminal', iconUrl: realIcon('win11', 'cmd') },
			{ label: 'Notepad', appId: 'win2k-notepad', iconUrl: realIcon('win11', 'notepad') },
			{ label: 'Paint', appId: 'winxp-mspaint', iconUrl: realIcon('win11', 'mspaint') },
			{ label: 'Task Manager', appId: 'win2k-taskmgr', iconUrl: realIcon('win11', 'control-panel') },
		];
		const payload = JSON.stringify({
			placeholder: cfg.searchPlaceholder,
			topApps,
			allApps,
			searchIcon: realCommonIcon('search'),
		}).replace(/<\//g, '<\\/');

		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 100%; height: 100%; overflow: hidden;
	background: transparent; color: #ffffff;
	font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif;
	font-size: 12px; user-select: none;
}
.wrap { display: flex; flex-direction: column; width: 100%; height: 100%; padding: 18px 20px; gap: 14px; }
.bar {
	display: flex; align-items: center; gap: 9px;
	padding: 9px 14px; border-radius: 20px;
	background: rgba(20, 20, 24, 0.9);
	border: 1px solid rgba(96, 205, 255, 0.55);
}
.bar img { width: 16px; height: 16px; filter: brightness(0) invert(1); }
.bar input {
	flex: 1; background: transparent; border: 0; outline: 0;
	color: #ffffff; font: inherit; font-size: 13px;
}
.bar input::placeholder { color: rgba(255, 255, 255, 0.62); }
.hdr { display: flex; justify-content: space-between; align-items: center; font-weight: 600; color: rgba(255,255,255,0.9); }
.hdr small { font-weight: 400; color: rgba(96, 205, 255, 0.85); font-size: 10px; }
.top-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; }
.card {
	display: flex; flex-direction: column; align-items: center; gap: 6px;
	padding: 12px 6px; border-radius: 8px;
	background: rgba(255, 255, 255, 0.06);
	border: 1px solid rgba(255, 255, 255, 0.08);
	color: #ffffff; font: inherit; font-size: 11px; cursor: pointer;
}
.card:hover { background: rgba(255, 255, 255, 0.13); border-color: rgba(255, 255, 255, 0.18); }
.card img { width: 28px; height: 28px; }
.results { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; }
.row {
	display: flex; align-items: center; gap: 10px;
	padding: 8px 10px; border: 0; border-radius: 6px;
	background: transparent; color: #ffffff; font: inherit;
	text-align: left; cursor: pointer;
}
.row:hover, .row.best { background: rgba(255, 255, 255, 0.1); }
.row img { width: 20px; height: 20px; }
.row img.mono { filter: brightness(0) invert(1); }
.row small { margin-left: auto; color: rgba(255, 255, 255, 0.55); font-size: 10px; }
</style>
</head>
<body>
<div class="wrap">
	<div class="bar">
		<img id="s-icon" alt="" />
		<input id="q" type="search" autocomplete="off" />
	</div>
	<div class="hdr"><span>Top apps</span><small>Windows Search WebView2</small></div>
	<div class="top-grid" id="top-grid"></div>
	<div class="hdr"><span id="res-hdr">Suggested</span></div>
	<div class="results" id="results"></div>
</div>
<script>
(function() {
	var data = ${payload};
	var post = function(obj) {
		if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
			window.chrome.webview.postMessage(obj);
		}
	};
	var isMono = function(u) { return typeof u === 'string' && u.indexOf('/fluent/') !== -1; };
	document.getElementById('s-icon').src = data.searchIcon;
	var qEl = document.getElementById('q');
	qEl.placeholder = data.placeholder;

	var topGrid = document.getElementById('top-grid');
	data.topApps.forEach(function(app) {
		var b = document.createElement('button');
		b.type = 'button';
		b.className = 'card';
		var img = document.createElement('img');
		img.src = app.iconUrl;
		var sp = document.createElement('span');
		sp.textContent = app.label;
		b.appendChild(img);
		b.appendChild(sp);
		b.addEventListener('click', function() { post({ type: 'launch', appId: app.appId }); });
		topGrid.appendChild(b);
	});

	var resEl = document.getElementById('results');
	var hdrEl = document.getElementById('res-hdr');
	function renderResults(query) {
		var q = query.trim().toLowerCase();
		hdrEl.textContent = q ? 'Best match' : 'Suggested apps and settings';
		var list = q
			? data.allApps.filter(function(a) {
				return a.label.toLowerCase().indexOf(q) !== -1 || a.appId.toLowerCase().indexOf(q) !== -1;
			})
			: data.allApps.slice(0, 8);
		resEl.innerHTML = '';
		list.slice(0, 10).forEach(function(app, idx) {
			var b = document.createElement('button');
			b.type = 'button';
			b.className = idx === 0 && q ? 'row best' : 'row';
			var img = document.createElement('img');
			img.src = app.iconUrl;
			if (isMono(app.iconUrl)) img.className = 'mono';
			var sp = document.createElement('span');
			sp.textContent = app.label;
			var tag = document.createElement('small');
			tag.textContent = app.appId === 'winxp-explorer' ? 'explorer.exe' : (app.action ? 'System' : 'App');
			b.appendChild(img);
			b.appendChild(sp);
			b.appendChild(tag);
			b.addEventListener('click', function() {
				if (app.action) post({ type: 'action', action: app.action });
				else if (app.appId) post({ type: 'launch', appId: app.appId });
			});
			resEl.appendChild(b);
		});
	}
	renderResults('');
	qEl.addEventListener('input', function() { renderResults(qEl.value); });
	qEl.addEventListener('keydown', function(ev) {
		if (ev.key === 'Enter') {
			var first = resEl.querySelector('button.row');
			if (first) first.click();
		} else if (ev.key === 'Escape') {
			post({ type: 'close' });
		}
	});
	window.addEventListener('message', function(ev) {
		if (ev.data && ev.data.__vibeWv2Host && typeof ev.data.message === 'string') {
			try {
				var parsed = JSON.parse(ev.data.message);
				if (parsed.type === 'focus-search') qEl.focus();
			} catch (e) {}
		}
	});
})();
</script>
</body>
</html>`;
	}

	private buildWin11WidgetsWebViewHtml(theme: KernelOsTheme): string {
		const payload = JSON.stringify({
			title: theme.title,
			version: theme.versionLabel,
			cpuCount: this.cpuCount,
			ramMb: this.ramMb,
			userName: this.userName,
			icons: {
				folder: modernColorIcon('folder'),
				terminal: modernColorIcon('terminal'),
				shield: modernColorIcon('shield'),
				settings: modernColorIcon('settings'),
				cloud: modernColorIcon('cloud'),
			},
		}).replace(/<\//g, '<\\/');

		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body {
	width: 100%; height: 100%; overflow: hidden;
	background: transparent; color: #ffffff;
	font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif;
	font-size: 12px; user-select: none;
}
.board {
	display: flex; flex-direction: column; gap: 12px;
	width: 100%; height: 100%; padding: 18px; overflow-y: auto;
}
.head { display: flex; justify-content: space-between; align-items: baseline; }
.clock { font-size: 24px; font-weight: 600; letter-spacing: -0.4px; }
.date { font-size: 11.5px; color: rgba(255, 255, 255, 0.72); }
.card {
	padding: 14px; border-radius: 10px;
	background: rgba(255, 255, 255, 0.08);
	border: 1px solid rgba(255, 255, 255, 0.12);
}
.card-title { font-size: 11px; font-weight: 600; color: rgba(255, 255, 255, 0.72); margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.4px; }
.weather { display: flex; align-items: center; justify-content: space-between; }
.temp { font-size: 30px; font-weight: 600; }
.w-desc { font-size: 12px; color: rgba(255, 255, 255, 0.84); }
.w-icon { width: 42px; height: 42px; }
.stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin-bottom: 10px; }
.stat {
	padding: 8px 10px; border-radius: 6px;
	background: rgba(0, 0, 0, 0.22);
}
.stat-k { font-size: 10px; color: rgba(255, 255, 255, 0.65); }
.stat-v { font-size: 13px; font-weight: 600; color: #60cdff; margin-top: 2px; }
.actions { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
.act {
	display: flex; align-items: center; gap: 8px;
	padding: 9px 10px; border-radius: 7px; border: 1px solid rgba(255, 255, 255, 0.1);
	background: rgba(255, 255, 255, 0.06); color: #ffffff; font: inherit; font-size: 11.5px;
	cursor: pointer; text-align: left;
}
.act:hover { background: rgba(255, 255, 255, 0.14); }
.act img { width: 18px; height: 18px; }
</style>
</head>
<body>
<div class="board">
	<div class="head">
		<div>
			<div class="clock" id="clk">--:--</div>
			<div class="date" id="dt"></div>
		</div>
		<span style="font-size:10px;color:rgba(96,205,255,0.85);">WebView2 Widgets</span>
	</div>
	<div class="card">
		<div class="card-title">Weather</div>
		<div class="weather">
			<div>
				<div class="temp">68&deg;F</div>
				<div class="w-desc">Partly Sunny &middot; San Francisco</div>
			</div>
			<img class="w-icon" id="w-icon" alt="" />
		</div>
	</div>
	<div class="card">
		<div class="card-title">System Performance</div>
		<div class="stats">
			<div class="stat"><div class="stat-k">Processor</div><div class="stat-v" id="st-cpu"></div></div>
			<div class="stat"><div class="stat-k">Memory</div><div class="stat-v" id="st-ram"></div></div>
			<div class="stat"><div class="stat-k">Kernel</div><div class="stat-v">NT 10.0.22631</div></div>
			<div class="stat"><div class="stat-k">Compositor</div><div class="stat-v">DWM Mica 60Hz</div></div>
		</div>
		<div class="actions">
			<button type="button" class="act" id="act-exp"><img id="i-exp" alt="" /><span>explorer.exe</span></button>
			<button type="button" class="act" id="act-tm"><img id="i-tm" alt="" /><span>Task Manager</span></button>
			<button type="button" class="act" id="act-term"><img id="i-term" alt="" /><span>Terminal</span></button>
			<button type="button" class="act" id="act-theme"><img id="i-theme" alt="" /><span>Personalize</span></button>
		</div>
	</div>
</div>
<script>
(function() {
	var data = ${payload};
	var post = function(obj) {
		if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
			window.chrome.webview.postMessage(obj);
		}
	};
	document.getElementById('w-icon').src = data.icons.cloud;
	document.getElementById('i-exp').src = data.icons.folder;
	document.getElementById('i-tm').src = data.icons.shield;
	document.getElementById('i-term').src = data.icons.terminal;
	document.getElementById('i-theme').src = data.icons.settings;
	document.getElementById('st-cpu').textContent = data.cpuCount + ' vCPU';
	document.getElementById('st-ram').textContent = data.ramMb + ' MB';

	function tick() {
		var now = new Date();
		var h = now.getHours() % 12 || 12;
		var m = String(now.getMinutes()).padStart(2, '0');
		document.getElementById('clk').textContent = h + ':' + m;
		document.getElementById('dt').textContent = now.toDateString();
	}
	tick();
	setInterval(tick, 10000);

	document.getElementById('act-exp').addEventListener('click', function() { post({ type: 'launch', appId: 'winxp-explorer' }); });
	document.getElementById('act-tm').addEventListener('click', function() { post({ type: 'launch', appId: 'win2k-taskmgr' }); });
	document.getElementById('act-term').addEventListener('click', function() { post({ type: 'launch', appId: 'terminal' }); });
	document.getElementById('act-theme').addEventListener('click', function() { post({ type: 'action', action: 'load-theme' }); });
})();
</script>
</body>
</html>`;
	}

	private buildWin11SearchOverlay(_theme: KernelOsTheme, _cfg: KernelMica11Config): HTMLDivElement {
		const panel = document.createElement('div');
		panel.className = 'w32-kdesk-win11-searchflyout';
		panel.hidden = true;
		this.win11SearchFlyoutEl = panel;
		return panel;
	}

	private buildWin11WidgetsOverlay(_theme: KernelOsTheme): HTMLDivElement {
		const panel = document.createElement('div');
		panel.className = 'w32-kdesk-win11-widgets';
		panel.hidden = true;
		this.win11WidgetsFlyoutEl = panel;
		return panel;
	}

	private buildMica11StartMenu(
		menu: HTMLDivElement,
		theme: KernelOsTheme,
		cfg: KernelMica11Config,
	): HTMLDivElement {
		menu.className = 'w32-kdesk-startmenu w32-kdesk-startmenu--mica11';

		const isMonoIcon = (url: string): boolean => url.includes('/fluent/');
		const allApps = searchKernelStartApps(theme, '').map((a) => ({
			label: a.label,
			appId: a.appId ?? '',
			action: a.action,
			iconUrl: a.iconUrl ?? modernColorIcon('apps'),
		}));
		const pinned = cfg.pinnedApps.map((a) => ({
			label: a.label,
			appId: a.appId ?? '',
			action: a.action,
			iconUrl: a.iconUrl ?? modernColorIcon('apps'),
		}));
		const recommended = [
			{
				label: 'Windows Explorer (explorer.exe)',
				subtitle: 'Official Shell Explorer',
				appId: 'winxp-explorer',
				iconUrl: modernColorIcon('folder'),
			},
			...cfg.recommended.slice(0, 3),
		];

		// Top pill search bar
		const searchWrap = document.createElement('div');
		searchWrap.className = 'w32-kdesk-win11-startsearch';
		const searchIcon = createIconImg(modernFluentIcon('search'), 'w32-kdesk-win11-search-icon');
		const searchInput = document.createElement('input');
		searchInput.type = 'search';
		searchInput.className = 'w32-kdesk-win11-startsearch-input';
		searchInput.placeholder = cfg.searchPlaceholder;
		searchInput.setAttribute('autocomplete', 'off');
		searchWrap.append(searchIcon, searchInput);

		// Scrollable body
		const body = document.createElement('div');
		body.className = 'w32-kdesk-win11-body';

		const pinnedSection = document.createElement('div');
		pinnedSection.className = 'w32-kdesk-win11-section';

		const pinnedHead = document.createElement('div');
		pinnedHead.className = 'w32-kdesk-win11-sec-head';
		const pinnedTitle = document.createElement('span');
		pinnedTitle.className = 'w32-kdesk-win11-section-title';
		pinnedTitle.textContent = 'Pinned';
		const allAppsBtn = document.createElement('button');
		allAppsBtn.type = 'button';
		allAppsBtn.className = 'w32-kdesk-win11-pillbtn';
		allAppsBtn.textContent = 'All apps >';
		pinnedHead.append(pinnedTitle, allAppsBtn);

		const pinnedGrid = document.createElement('div');
		pinnedGrid.className = 'w32-kdesk-win11-pinned';

		let showingAll = false;
		const renderApps = (
			list: ReadonlyArray<{
				label: string;
				appId: string;
				action?: KernelStartMenuAction;
				iconUrl: string;
			}>,
		): void => {
			pinnedGrid.innerHTML = '';
			for (const app of list) {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'w32-kdesk-win11-app';
				const img = createIconImg(
					app.iconUrl,
					isMonoIcon(app.iconUrl)
						? 'w32-kdesk-win11-app-icon is-mono'
						: 'w32-kdesk-win11-app-icon',
				);
				const lbl = document.createElement('span');
				lbl.className = 'w32-kdesk-win11-app-label';
				lbl.textContent = app.label;
				btn.append(img, lbl);
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					this.closeStartMenu();
					if (app.action) this.handleMenuAction(app.action);
					else if (app.appId) this.launchApp(app.appId);
				});
				pinnedGrid.appendChild(btn);
			}
		};

		renderApps(pinned);
		pinnedSection.append(pinnedHead, pinnedGrid);

		allAppsBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			showingAll = !showingAll;
			allAppsBtn.textContent = showingAll ? '< Back' : 'All apps >';
			pinnedTitle.textContent = showingAll ? 'All apps' : 'Pinned';
			renderApps(showingAll ? allApps.slice(0, 18) : pinned);
		});

		searchInput.addEventListener('input', () => {
			const q = searchInput.value.trim().toLowerCase();
			if (!q) {
				pinnedTitle.textContent = showingAll ? 'All apps' : 'Pinned';
				renderApps(showingAll ? allApps.slice(0, 18) : pinned);
				return;
			}
			pinnedTitle.textContent = 'Search results';
			const matches = allApps.filter(
				(a) => a.label.toLowerCase().includes(q) || a.appId.toLowerCase().includes(q),
			);
			renderApps(matches.slice(0, 12));
		});

		searchInput.addEventListener('keydown', (ev) => {
			if (ev.key === 'Enter') {
				const first = pinnedGrid.querySelector<HTMLButtonElement>('button.w32-kdesk-win11-app');
				first?.click();
			} else if (ev.key === 'Escape') {
				this.closeStartMenu();
			}
		});

		// Recommended section
		const recSection = document.createElement('div');
		recSection.className = 'w32-kdesk-win11-section';
		const recHead = document.createElement('div');
		recHead.className = 'w32-kdesk-win11-sec-head';
		const recTitle = document.createElement('span');
		recTitle.className = 'w32-kdesk-win11-section-title';
		recTitle.textContent = 'Recommended';
		recHead.appendChild(recTitle);

		const recGrid = document.createElement('div');
		recGrid.className = 'w32-kdesk-win11-recommended';
		for (const item of recommended) {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-win11-rec-item';
			const img = createIconImg(
				item.iconUrl,
				isMonoIcon(item.iconUrl)
					? 'w32-kdesk-win11-rec-icon is-mono'
					: 'w32-kdesk-win11-rec-icon',
			);
			const meta = document.createElement('span');
			meta.className = 'w32-kdesk-win11-rec-meta';
			const t = document.createElement('span');
			t.className = 'w32-kdesk-win11-rec-title';
			t.textContent = item.label;
			const s = document.createElement('span');
			s.className = 'w32-kdesk-win11-rec-sub';
			s.textContent = item.subtitle;
			meta.append(t, s);
			btn.append(img, meta);
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				this.closeStartMenu();
				this.launchApp(item.appId);
			});
			recGrid.appendChild(btn);
		}
		recSection.append(recHead, recGrid);

		body.append(pinnedSection, recSection);

		// Footer: User, Load Theme, Power
		const footer = document.createElement('div');
		footer.className = 'w32-kdesk-win11-footer';

		const userBtn = document.createElement('button');
		userBtn.type = 'button';
		userBtn.className = 'w32-kdesk-win11-userbtn';
		const userAvatar = createIconImg(modernColorIcon('person'), 'w32-kdesk-win11-user-avatar');
		const userLabel = document.createElement('span');
		userLabel.textContent = this.userName;
		userBtn.append(userAvatar, userLabel);
		userBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.closeStartMenu();
			this.launchApp('winxp-explorer');
		});

		const themeBtn = document.createElement('button');
		themeBtn.type = 'button';
		themeBtn.className = 'w32-kdesk-win11-userbtn';
		const themeIcon = createIconImg(modernFluentIcon('settings'), 'w32-kdesk-win11-footer-icon is-mono');
		const themeLabel = document.createElement('span');
		themeLabel.textContent = 'Load Theme';
		themeBtn.append(themeIcon, themeLabel);
		themeBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.handleMenuAction('load-theme');
		});

		const powerBtn = document.createElement('button');
		powerBtn.type = 'button';
		powerBtn.className = 'w32-kdesk-win11-powerbtn';
		powerBtn.title = 'Power';
		powerBtn.appendChild(createIconImg(modernFluentIcon('power'), 'w32-kdesk-win11-footer-icon is-mono'));
		powerBtn.addEventListener('click', (ev) => {
			ev.stopPropagation();
			this.handleMenuAction('shutdown');
		});

		footer.append(userBtn, themeBtn, powerBtn);
		menu.append(searchWrap, body, footer);
		return menu;
	}

	private buildQuickSettingsOverlay(cfg: KernelMica11Config): HTMLDivElement {
		const panel = document.createElement('div');
		panel.className = 'w32-kdesk-quicksettings';
		panel.hidden = true;

		const toggles = document.createElement('div');
		toggles.className = 'w32-kdesk-qs-grid';
		for (const name of cfg.quickSettingsToggles) {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-qs-toggle';
			if (name === 'Wi-Fi' || name === 'Bluetooth') btn.classList.add('is-active');
			btn.textContent = name;
			btn.addEventListener('click', () => btn.classList.toggle('is-active'));
			toggles.appendChild(btn);
		}

		const sliders = document.createElement('div');
		sliders.className = 'w32-kdesk-qs-sliders';

		const addSlider = (labelText: string, initial: number): void => {
			const row = document.createElement('label');
			row.className = 'w32-kdesk-qs-slider-row';
			const lbl = document.createElement('span');
			lbl.className = 'w32-kdesk-qs-slider-label';
			lbl.textContent = labelText;
			const input = document.createElement('input');
			input.type = 'range';
			input.min = '0';
			input.max = '100';
			input.value = String(initial);
			input.className = 'w32-kdesk-qs-slider';
			const val = document.createElement('span');
			val.className = 'w32-kdesk-qs-slider-val';
			val.textContent = `${initial}%`;
			input.addEventListener('input', () => {
				val.textContent = `${input.value}%`;
			});
			row.append(lbl, input, val);
			sliders.appendChild(row);
		};

		addSlider('Brightness', 85);
		addSlider('Volume', 70);

		const footer = document.createElement('div');
		footer.className = 'w32-kdesk-qs-footer';
		footer.textContent = 'Battery 96% | Connected';

		panel.append(toggles, sliders, footer);
		this.quickSettingsEl = panel;
		return panel;
	}

	private appendMenuEntries(parent: HTMLElement, entries: readonly KernelStartMenuEntry[]): void {
		for (const entry of entries) {
			if (entry.separatorBefore) {
				const sep = document.createElement('div');
				sep.className = 'w32-kdesk-menu-sep';
				parent.appendChild(sep);
			}

			const itemWrap = document.createElement('div');
			itemWrap.className = 'w32-kdesk-menuitem-wrap';

			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-menuitem';
			btn.setAttribute('role', 'menuitem');

			if (entry.iconUrl) {
				const img = document.createElement('img');
				img.className = 'w32-kdesk-menuitem-icon';
				img.src = entry.iconUrl;
				img.alt = '';
				img.draggable = false;
				img.decoding = 'async';
				img.loading = 'eager';
				btn.appendChild(img);
			}

			const lbl = document.createElement('span');
			lbl.className = 'w32-kdesk-menuitem-label';
			lbl.textContent = entry.label;
			btn.appendChild(lbl);

			if (entry.children && entry.children.length > 0) {
				const arrow = document.createElement('span');
				arrow.className = 'w32-kdesk-menuitem-arrow';
				arrow.textContent = '>';
				btn.appendChild(arrow);

				const submenu = document.createElement('div');
				submenu.className = 'w32-kdesk-submenu';
				this.appendMenuEntries(submenu, entry.children);

				itemWrap.classList.add('has-children');
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					const opening = !itemWrap.classList.contains('is-subopen');
					if (opening) {
						for (const prev of this.openSubmenuWraps) {
							if (prev !== itemWrap && prev.parentNode === parent) {
								prev.classList.remove('is-subopen');
								this.openSubmenuWraps.delete(prev);
							}
						}
						itemWrap.classList.add('is-subopen');
						this.openSubmenuWraps.add(itemWrap);
					} else {
						itemWrap.classList.remove('is-subopen');
						this.openSubmenuWraps.delete(itemWrap);
					}
				});
				itemWrap.append(btn, submenu);
			} else {
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (entry.action) {
						this.handleMenuAction(entry.action);
					} else if (entry.appId) {
						this.launchApp(entry.appId);
					}
				});
				itemWrap.appendChild(btn);
			}

			parent.appendChild(itemWrap);
		}
	}

	private handleMenuAction(action: KernelStartMenuAction): void {
		this.closeStartMenu();
		if (action === 'run') {
			this.showRunDialog();
		} else if (action === 'help' || action === 'about') {
			this.showHelpDialog();
		} else if (action === 'lock') {
			this.lockWorkstation();
		} else if (action === 'shutdown' || action === 'logoff') {
			this.showShutdownDialog(action);
		} else if (action === 'load-theme') {
			this.openThemeFilePicker();
		} else if (action === 'toggle-seamless') {
			this.toggleSeamlessMode();
		}
	}

	openThemeFilePicker(): void {
		if (this.disposed || typeof document === 'undefined') return;
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = '.theme,.msstyles,.ini';
		input.style.display = 'none';
		input.addEventListener('change', () => {
			const file = input.files?.[0];
			input.remove();
			if (file) {
				void this.loadThemeFile(file);
			}
		});
		document.body.appendChild(input);
		input.click();
	}

	async loadThemeFile(file: File): Promise<void> {
		if (this.disposed) return;
		try {
			const bytes = new Uint8Array(await file.arrayBuffer());
			const lower = file.name.toLowerCase();
			if (lower.endsWith('.msstyles')) {
				const parsedMs = parseMsstylesPe(bytes);
				if (!parsedMs.isValidPe) {
					this.showToast(`Invalid .msstyles PE file: ${file.name}`);
					return;
				}
				this.activeMsstylesParsed = parsedMs;
				const baseTheme =
					this.activeThemeParsed ??
					parseWindowsThemeIni(`[Theme]\nDisplayName=${file.name}\n[VisualStyles]\nPath=${file.name}`);
				this.activeThemeParsed = baseTheme;
				applyCustomWindowsTheme(this.rootEl, baseTheme, parsedMs);
				this.dwm.setProfile(parsedMs.detectedProfile);
				this.showToast(`Loaded visual style: ${file.name} (${parsedMs.detectedProfile})`);
			} else {
				const parsedTheme = parseWindowsThemeIni(bytes);
				this.activeThemeParsed = parsedTheme;
				applyCustomWindowsTheme(this.rootEl, parsedTheme, this.activeMsstylesParsed ?? undefined);
				this.dwm.setProfile(parsedTheme.detectedProfile);
				if (parsedTheme.colors.Background?.hex && this.rootEl) {
					this.rootEl.style.setProperty('--kdesk-bg-color', parsedTheme.colors.Background.hex);
					this.wallpaperLayer.setWallpaper({
						...this.wallpaperLayer.config,
						backgroundColor: parsedTheme.colors.Background.hex,
					});
				}
				this.showToast(`Loaded theme: ${parsedTheme.displayName || file.name}`);
			}
		} catch (err) {
			this.showToast(`Failed to load theme: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/**
	 * Updates the desktop wallpaper 100% via the pure CSS offload layer.
	 * Supports all Windows modes: fill, fit, stretch, tile, center, span, solid, slideshow.
	 */
	setWallpaper(config: CssWallpaperConfig): WallpaperCssProperties {
		const css = this.wallpaperLayer.setWallpaper(config);
		if (this.rootEl) {
			this.rootEl.style.setProperty('--kdesk-bg-color', css.backgroundColor);
			this.rootEl.style.setProperty('--kdesk-bg', css.backgroundImage);
		}
		return css;
	}

	/**
	 * Applies Windows registry wallpaper settings (WallpaperStyle, TileWallpaper,
	 * Background RGB color, and wallpaper path) directly to the CSS wallpaper layer.
	 */
	setWallpaperFromRegistry(input: WallpaperRegistryInput): WallpaperCssProperties {
		const css = this.wallpaperLayer.setFromRegistry(input);
		if (this.rootEl) {
			this.rootEl.style.setProperty('--kdesk-bg-color', css.backgroundColor);
			this.rootEl.style.setProperty('--kdesk-bg', css.backgroundImage);
		}
		return css;
	}

	/**
	 * Applies a standard Win32 cursor ID (IDC_ARROW, IDC_IBEAM, IDC_WAIT, IDC_HAND,
	 * IDC_SIZENWSE, etc.) or cursor kind through HostOffloadPack CSS cursor mapping.
	 */
	setCursor(kindOrIdc: HostCursorKind | number | string): CursorCssRule {
		return this.hostOffload.cursor.setCursor(kindOrIdc, this.rootEl ?? undefined);
	}

	/**
	 * Wires a live Win32HleSubsystem to this desktop's CssWallpaperLayer and HostOffloadManager.
	 * Forwards SPI_SETDESKWALLPAPER, wallpaper registry changes, SetCursor, and Shell_NotifyIcon
	 * tooltip updates cleanly to CSS/host offload with zero extra guest UI chrome.
	 */
	bindWin32Hle(hle: Win32HleSubsystem): () => void {
		if (this.boundWin32Unbind) {
			this.boundWin32Unbind();
			this.boundWin32Unbind = null;
		}
		hle.hostOffload.setEra(this.hostOffload.cursor.getEra());

		const onWallpaperChange = (ev: Win32WallpaperChangeEvent): void => {
			if (this.disposed) return;
			this.setWallpaperFromRegistry({
				wallpaperPath: ev.wallpaperPath,
				wallpaperStyle: ev.wallpaperStyle,
				tileWallpaper: ev.tileWallpaper,
				backgroundRgb: ev.backgroundColor,
			});
		};
		const onCursorChange = (ev: Win32CursorChangeEvent): void => {
			if (this.disposed) return;
			this.setCursor(ev.idc);
		};
		const onTrayIconChange = (ev: Win32TrayIconEvent): void => {
			if (this.disposed) return;
			const key = `${ev.hwnd}:${ev.uID}`;
			if (ev.action === 'delete') {
				this.trayTooltips.delete(key);
			} else if (ev.hasTip) {
				this.trayTooltips.set(key, ev.tooltip);
			}
			this.hostOffload.ambient.recordSuppressedPoll('shell_notify_icon');
			this.applyAmbientTrayTooltip();
		};

		hle.setCssWallpaperOffload(true, onWallpaperChange);
		hle.setHostCursorTarget(this.rootEl, onCursorChange);
		hle.setTrayIconChangeListener(onTrayIconChange);

		const unbind = (): void => {
			hle.setCssWallpaperOffload(false, undefined);
			hle.setHostCursorTarget(null, undefined);
			hle.setTrayIconChangeListener(null);
			if (this.boundWin32Unbind === unbind) {
				this.boundWin32Unbind = null;
			}
		};
		this.boundWin32Unbind = unbind;
		return unbind;
	}

	private applyAmbientTrayTooltip(): void {
		if (!this.clockEl) return;
		const tips = Array.from(this.trayTooltips.values()).filter((t) => t.length > 0);
		if (tips.length > 0) {
			this.clockEl.setAttribute('data-tray-tooltip', tips[tips.length - 1]);
		} else {
			this.clockEl.removeAttribute?.('data-tray-tooltip');
		}
	}

	openFramedWindow(opts: {
		title: string;
		iconUrl?: string;
		width?: number;
		height?: number;
		x?: number;
		y?: number;
		content?: HTMLElement;
		onClose?: () => void;
	}): DwmWindowSurface {
		const hwnd = this.nextHwnd++;
		const offset = (this.framedWindows.size % 8) * 26;
		const bounds = this.surfaceEl?.getBoundingClientRect();
		const maxW = bounds && bounds.width > 200 ? Math.floor(bounds.width - 24) : 960;
		const maxH = bounds && bounds.height > 160 ? Math.floor(bounds.height - 24) : 640;
		const width = Math.min(opts.width ?? 640, maxW);
		const height = Math.min(opts.height ?? 440, maxH);
		const x = opts.x ?? Math.min(44 + offset, Math.max(8, maxW - width));
		const y = opts.y ?? Math.min(28 + offset, Math.max(8, maxH - height));

		const surface = this.dwm.createWindow({
			hwnd,
			title: opts.title,
			iconUrl: opts.iconUrl ?? '',
			width,
			height,
			x,
			y,
			active: true,
		});
		this.framedWindows.set(hwnd, { surface, onClose: opts.onClose });

		if (opts.content && surface.clientSlot) {
			surface.clientSlot.innerHTML = '';
			surface.clientSlot.appendChild(opts.content);
		}

		const frame = surface.frameElement;
		if (frame) {
			frame.addEventListener('mousedown', () => {
				this.dwm.focusWindow(hwnd);
				this.renderTasks();
			});

			const titlebar = frame.querySelector('.w32-dwm-titlebar') as HTMLElement | null;
			if (titlebar) {
				titlebar.addEventListener('dblclick', (ev) => {
					const target = ev.target as HTMLElement | null;
					if (target && target.closest('.w32-dwm-btn')) return;
					this.dwm.updateWindow(hwnd, { maximized: !surface.maximized });
					this.renderTasks();
				});
			}
		}

		this.renderTasks();
		return surface;
	}

	private findActiveFramedHwnd(): number | null {
		let bestHwnd: number | null = null;
		let bestZ = -Infinity;
		for (const [hwnd, entry] of this.framedWindows) {
			if (entry.surface.minimized) continue;
			if (entry.surface.active) return hwnd;
			if (entry.surface.zIndex > bestZ) {
				bestZ = entry.surface.zIndex;
				bestHwnd = hwnd;
			}
		}
		return bestHwnd;
	}

	closeFramedWindow(hwnd: number): void {
		const entry = this.framedWindows.get(hwnd);
		if (!entry) return;
		this.framedWindows.delete(hwnd);
		this.dwm.destroyWindow(hwnd);
		entry.onClose?.();
		this.renderTasks();
	}

	private openContextMenuItems(
		x: number,
		y: number,
		items: ReadonlyArray<{
			label?: string;
			separator?: boolean;
			disabled?: boolean;
			shortcut?: string;
			iconUrl?: string;
			onClick?: () => void;
			children?: ReadonlyArray<{ label: string; onClick?: () => void; disabled?: boolean }>;
		}>,
	): void {
		if (!this.contextMenuEl) return;
		this.closeAllFlyouts();
		const menu = this.contextMenuEl;
		menu.innerHTML = '';
		menu.className = `w32-kdesk-ctxmenu w32-kdesk-ctxmenu--${this._theme.chromeStyle}`;

		for (const item of items) {
			if (item.separator) {
				const sep = document.createElement('div');
				sep.className = 'w32-kdesk-ctx-sep';
				menu.appendChild(sep);
				continue;
			}

			const wrap = document.createElement('div');
			wrap.className = 'w32-kdesk-ctx-wrap';

			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'w32-kdesk-ctx-item';
			if (item.disabled) {
				btn.disabled = true;
				btn.classList.add('is-disabled');
			}

			const iconSlot = document.createElement('span');
			iconSlot.className = 'w32-kdesk-ctx-icon-slot';
			if (item.iconUrl) {
				iconSlot.appendChild(createIconImg(item.iconUrl, 'w32-kdesk-ctx-icon'));
			}
			btn.appendChild(iconSlot);

			const lbl = document.createElement('span');
			lbl.className = 'w32-kdesk-ctx-label';
			lbl.textContent = item.label ?? '';
			btn.appendChild(lbl);

			if (item.shortcut) {
				const sc = document.createElement('span');
				sc.className = 'w32-kdesk-ctx-shortcut';
				sc.textContent = item.shortcut;
				btn.appendChild(sc);
			}

			if (item.children && item.children.length > 0) {
				const arrow = document.createElement('span');
				arrow.className = 'w32-kdesk-ctx-arrow';
				arrow.textContent = '\u25B8';
				btn.appendChild(arrow);

				const sub = document.createElement('div');
				sub.className = `w32-kdesk-ctxmenu w32-kdesk-ctxmenu--${this._theme.chromeStyle} w32-kdesk-ctx-sub`;
				for (const child of item.children) {
					const cBtn = document.createElement('button');
					cBtn.type = 'button';
					cBtn.className = 'w32-kdesk-ctx-item';
					if (child.disabled) {
						cBtn.disabled = true;
						cBtn.classList.add('is-disabled');
					}
					const cSlot = document.createElement('span');
					cSlot.className = 'w32-kdesk-ctx-icon-slot';
					const cLbl = document.createElement('span');
					cLbl.className = 'w32-kdesk-ctx-label';
					cLbl.textContent = child.label;
					cBtn.append(cSlot, cLbl);
					cBtn.addEventListener('click', (ev) => {
						ev.stopPropagation();
						menu.hidden = true;
						child.onClick?.();
					});
					sub.appendChild(cBtn);
				}
				wrap.classList.add('has-children');
				wrap.append(btn, sub);
			} else {
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (item.disabled) return;
					menu.hidden = true;
					item.onClick?.();
				});
				wrap.appendChild(btn);
			}

			menu.appendChild(wrap);
		}

		menu.hidden = false;
		const surfRect = this.surfaceEl?.getBoundingClientRect();
		const menuW = menu.offsetWidth || 230;
		const menuH = menu.offsetHeight || 220;
		const maxX = surfRect ? Math.max(4, surfRect.width - menuW - 6) : x;
		const maxY = surfRect ? Math.max(4, surfRect.height - menuH - 6) : y;
		menu.style.left = `${Math.max(4, Math.min(Math.round(x), maxX))}px`;
		menu.style.top = `${Math.max(4, Math.min(Math.round(y), maxY))}px`;
	}

	private openDesktopContextMenu(x: number, y: number): void {
		const style = this._theme.chromeStyle;
		const refreshDesktop = (): void => {
			this.renderTasks();
			this.updateClock(true);
		};
		const viewSubmenu = [
			{ label: 'Large icons', onClick: () => this.showToast('Icon view set to Large icons') },
			{ label: 'Medium icons', onClick: () => this.showToast('Icon view set to Medium icons') },
			{ label: 'Small icons', onClick: () => this.showToast('Icon view set to Small icons') },
		];
		const sortSubmenu = [
			{ label: 'Name', onClick: () => this.showToast('Sorted desktop icons by Name') },
			{ label: 'Size', onClick: () => this.showToast('Sorted desktop icons by Size') },
			{ label: 'Item type', onClick: () => this.showToast('Sorted desktop icons by Item type') },
			{ label: 'Date modified', onClick: () => this.showToast('Sorted desktop icons by Date modified') },
		];
		const newSubmenu = [
			{ label: 'Folder', onClick: () => this.launchApp('winxp-explorer') },
			{ label: 'Text Document', onClick: () => this.launchApp('win2k-notepad') },
		];

		if (style === 'mica11') {
			this.openContextMenuItems(x, y, [
				{ label: 'View', iconUrl: modernFluentIcon('grid'), children: viewSubmenu },
				{ label: 'Sort by', iconUrl: modernFluentIcon('apps'), children: sortSubmenu },
				{ label: 'Refresh', onClick: refreshDesktop },
				{ separator: true },
				{ label: 'New', iconUrl: modernFluentIcon('document'), children: newSubmenu },
				{ separator: true },
				{
					label: 'Display settings',
					iconUrl: modernFluentIcon('computer'),
					onClick: () => this.launchApp('winxp-dxdiag'),
				},
				{
					label: 'Personalize',
					iconUrl: modernFluentIcon('paint'),
					onClick: () => this.openThemeFilePicker(),
				},
				{
					label: 'Open in Terminal',
					iconUrl: modernFluentIcon('terminal'),
					onClick: () => this.launchApp('terminal'),
				},
				{ separator: true },
				{
					label: 'Show more options',
					shortcut: 'Shift+F10',
					onClick: () => this.openLegacyWin10ContextMenu(x, y),
				},
			]);
			return;
		}

		if (style === 'fluent10' || style === 'metro81') {
			this.openLegacyWin10ContextMenu(x, y);
			return;
		}

		if (style === 'aero7') {
			this.openContextMenuItems(x, y, [
				{ label: 'View', children: viewSubmenu },
				{ label: 'Sort by', children: sortSubmenu },
				{ label: 'Refresh', onClick: refreshDesktop },
				{ separator: true },
				{ label: 'Paste', disabled: true },
				{ separator: true },
				{ label: 'New', children: newSubmenu },
				{ separator: true },
				{
					label: 'Screen resolution',
					iconUrl: modernColorIcon('computer'),
					onClick: () => this.launchApp('winxp-dxdiag'),
				},
				{
					label: 'Gadgets',
					iconUrl: modernColorIcon('apps'),
					onClick: () => this.showHelpDialog(),
				},
				{
					label: 'Personalize',
					iconUrl: modernColorIcon('paint'),
					onClick: () => this.launchApp('winxp-dxdiag'),
				},
			]);
			return;
		}

		// Windows XP (lunaXp) and Classic (95 / NT4 / 98 / ME / 2000)
		this.openContextMenuItems(x, y, [
			{ label: 'Arrange Icons By', children: sortSubmenu },
			{ label: 'Refresh', onClick: refreshDesktop },
			{ separator: true },
			{ label: 'Paste', disabled: true },
			{ separator: true },
			{ label: 'New', children: newSubmenu },
			{ separator: true },
			{
				label: 'Properties',
				onClick: () => this.launchApp('winxp-dxdiag'),
			},
		]);
	}

	private openLegacyWin10ContextMenu(x: number, y: number): void {
		const refreshDesktop = (): void => {
			this.renderTasks();
			this.updateClock(true);
		};
		this.openContextMenuItems(x, y, [
			{
				label: 'View',
				children: [
					{ label: 'Large icons' },
					{ label: 'Medium icons' },
					{ label: 'Small icons' },
				],
			},
			{
				label: 'Sort by',
				children: [
					{ label: 'Name' },
					{ label: 'Size' },
					{ label: 'Item type' },
					{ label: 'Date modified' },
				],
			},
			{ label: 'Refresh', onClick: refreshDesktop },
			{ separator: true },
			{ label: 'Paste', disabled: true },
			{ separator: true },
			{
				label: 'New',
				children: [
					{ label: 'Folder', onClick: () => this.launchApp('winxp-explorer') },
					{ label: 'Text Document', onClick: () => this.launchApp('win2k-notepad') },
				],
			},
			{ separator: true },
			{
				label: 'Display settings',
				iconUrl: modernColorIcon('computer'),
				onClick: () => this.launchApp('winxp-dxdiag'),
			},
			{
				label: 'Personalize',
				iconUrl: modernColorIcon('paint'),
				onClick: () => this.openThemeFilePicker(),
			},
		]);
	}

	private showToast(message: string): void {
		// Pre-2000 classic Windows shells did not have modern toast pills or status balloons.
		if (
			this.profile === 'win95' ||
			this.profile === 'win98' ||
			this.profile === 'winme' ||
			this.profile === 'winnt4'
		) {
			return;
		}
		if (!this.toastEl) return;
		this.toastEl.textContent = message;
		this.toastEl.hidden = false;
		if (this.toastTimer !== null) clearTimeout(this.toastTimer);
		this.toastTimer = setTimeout(() => {
			if (this.toastEl) this.toastEl.hidden = true;
			this.toastTimer = null;
		}, 3500);
	}

	private showRunDialog(): void {
		if (!this.dialogHostEl) return;
		this.dialogHostEl.innerHTML = '';

		const dlg = document.createElement('div');
		dlg.className = 'w32-kdesk-dialog';
		dlg.setAttribute('role', 'dialog');

		const titlebar = document.createElement('div');
		titlebar.className = 'w32-kdesk-dialog-title';
		titlebar.textContent = 'Run';

		const body = document.createElement('div');
		body.className = 'w32-kdesk-dialog-body';

		const msg = document.createElement('p');
		msg.textContent =
			'Type the name of a program or Win32 command (notepad, calc, mspaint, cmd, winver) and the JS/TS NT kernel will open it for you.';

		const form = document.createElement('form');
		form.className = 'w32-kdesk-run-form';

		const row = document.createElement('div');
		row.className = 'w32-kdesk-run-row';
		const label = document.createElement('label');
		label.textContent = 'Open:';
		const input = document.createElement('input');
		input.type = 'text';
		input.className = 'w32-kdesk-run-input';
		input.placeholder = 'notepad';
		row.append(label, input);

		const actions = document.createElement('div');
		actions.className = 'w32-kdesk-dialog-actions';

		const okBtn = document.createElement('button');
		okBtn.type = 'submit';
		okBtn.className = 'w32-kdesk-btn';
		okBtn.textContent = 'OK';

		const cancelBtn = document.createElement('button');
		cancelBtn.type = 'button';
		cancelBtn.className = 'w32-kdesk-btn';
		cancelBtn.textContent = 'Cancel';
		cancelBtn.addEventListener('click', () => {
			if (this.dialogHostEl) this.dialogHostEl.innerHTML = '';
		});

		actions.append(okBtn, cancelBtn);
		form.append(row, actions);
		form.addEventListener('submit', (ev) => {
			ev.preventDefault();
			const raw = input.value.trim();
			if (this.dialogHostEl) this.dialogHostEl.innerHTML = '';
			if (raw) {
				this.launchApp(raw);
			}
		});

		body.append(msg, form);
		dlg.append(titlebar, body);
		this.dialogHostEl.appendChild(dlg);
		input.focus();
	}

	private showHelpDialog(): void {
		if (!this.dialogHostEl) return;
		this.dialogHostEl.innerHTML = '';
		const theme = this._theme;

		const dlg = document.createElement('div');
		dlg.className = 'w32-kdesk-dialog';
		dlg.setAttribute('role', 'dialog');

		const titlebar = document.createElement('div');
		titlebar.className = 'w32-kdesk-dialog-title';
		titlebar.textContent = `About ${theme.title}`;

		const body = document.createElement('div');
		body.className = 'w32-kdesk-dialog-body';

		const info = document.createElement('p');
		info.textContent = `${theme.title} (Version ${theme.versionLabel}) running on the native JS/TS NT Kernel (${this.cpuCount} ${this.cpuCount === 1 ? 'CPU' : 'CPUs'}, ${this.ramMb} MB RAM) with zero Microsoft kernel binaries.`;

		const actions = document.createElement('div');
		actions.className = 'w32-kdesk-dialog-actions';
		const okBtn = document.createElement('button');
		okBtn.type = 'button';
		okBtn.className = 'w32-kdesk-btn';
		okBtn.textContent = 'OK';
		okBtn.addEventListener('click', () => {
			if (this.dialogHostEl) this.dialogHostEl.innerHTML = '';
		});
		actions.appendChild(okBtn);

		body.append(info, actions);
		dlg.append(titlebar, body);
		this.dialogHostEl.appendChild(dlg);
		okBtn.focus();
	}

	private showShutdownDialog(action: 'shutdown' | 'logoff'): void {
		if (!this.dialogHostEl) return;
		this.dialogHostEl.innerHTML = '';

		const dlg = document.createElement('div');
		dlg.className = 'w32-kdesk-dialog';
		dlg.setAttribute('role', 'dialog');

		const titlebar = document.createElement('div');
		titlebar.className = 'w32-kdesk-dialog-title';
		titlebar.textContent = action === 'logoff' ? 'Log Off Windows' : `Shut Down ${this._theme.title}`;

		const body = document.createElement('div');
		body.className = 'w32-kdesk-dialog-body';

		const msg = document.createElement('p');
		msg.textContent =
			action === 'logoff'
				? `Are you sure you want to log off ${this.userName}?`
				: `End this ${this._theme.title} JS/TS NT Kernel session?`;

		const actions = document.createElement('div');
		actions.className = 'w32-kdesk-dialog-actions';

		const okBtn = document.createElement('button');
		okBtn.type = 'button';
		okBtn.className = 'w32-kdesk-btn';
		okBtn.textContent = 'Yes';
		okBtn.addEventListener('click', () => {
			if (this.dialogHostEl) this.dialogHostEl.innerHTML = '';
			if (action === 'logoff') {
				this.winlogon.WlxLogoff();
			} else {
				this.winlogon.WlxShutdown(WLX_SAS_ACTION_SHUTDOWN_POWER_OFF);
			}
		});

		const cancelBtn = document.createElement('button');
		cancelBtn.type = 'button';
		cancelBtn.className = 'w32-kdesk-btn';
		cancelBtn.textContent = 'No';
		cancelBtn.addEventListener('click', () => {
			if (this.dialogHostEl) this.dialogHostEl.innerHTML = '';
		});

		actions.append(okBtn, cancelBtn);
		body.append(msg, actions);
		dlg.append(titlebar, body);
		this.dialogHostEl.appendChild(dlg);
		okBtn.focus();
	}

	private applyIconSelectionClasses(): void {
		for (const [id, el] of this.iconElements) {
			el.classList.toggle('is-selected', this.selectedIconIds.has(id));
		}
	}

	private updateHardwareBadge(): void {
		if (!this.hwBadgeEl) return;
		const cpuWord = this.cpuCount === 1 ? 'CPU' : 'CPUs';
		this.hwBadgeEl.textContent = `${this.cpuCount} ${cpuWord}, ${this.ramMb} MB | 100% JS/TS NT Kernel`;
		this.hwBadgeEl.title = `${this._theme.title} (${this._theme.versionLabel}) running with zero ntoskrnl.exe, vmm32.vxd, or win32k.sys`;
	}

	private updateClock(force = false): void {
		const now = new Date();
		const minuteKey =
			(((now.getFullYear() * 12 + now.getMonth()) * 31 + now.getDate()) * 24 + now.getHours()) * 60 +
			now.getMinutes();
		if (!force && minuteKey === this.lastClockMinuteKey) {
			return;
		}
		if (minuteKey !== this.lastClockMinuteKey) {
			this.hostOffload.ambient.recordSuppressedPoll('tray_clock');
		}
		this.lastClockMinuteKey = minuteKey;
		const ambientClock = this.hostOffload.ambient.formatTrayClock(now);
		if (this.clockEl) {
			const nextTime = ambientClock.timeText;
			if (this.clockEl.textContent !== nextTime) {
				this.clockEl.textContent = nextTime;
			}
			const nextTitle = now.toDateString();
			if (this.clockEl.title !== nextTitle) {
				this.clockEl.title = nextTitle;
			}
		}
		if (this.clockDateEl) {
			const nextDate = ambientClock.dateText;
			if (this.clockDateEl.textContent !== nextDate) {
				this.clockDateEl.textContent = nextDate;
			}
		}
		if (this.metroClockTimeEl) {
			const nextMetroTime = formatMetroClockTime(now);
			if (this.metroClockTimeEl.textContent !== nextMetroTime) {
				this.metroClockTimeEl.textContent = nextMetroTime;
			}
		}
		if (this.metroClockDateEl) {
			const nextMetroDate = formatMetroClockDate(now);
			if (this.metroClockDateEl.textContent !== nextMetroDate) {
				this.metroClockDateEl.textContent = nextMetroDate;
			}
		}
	}

	private lastTasksSignature = '';

	private handleFramedTaskFocus(hwnd: number): void {
		const entry = this.framedWindows.get(hwnd);
		if (!entry) return;
		const s = entry.surface;
		if (s.minimized) {
			this.dwm.updateWindow(hwnd, { minimized: false, active: true });
			this.dwm.focusWindow(hwnd);
		} else if (s.active) {
			this.dwm.updateWindow(hwnd, { minimized: true, active: false });
		} else {
			this.dwm.focusWindow(hwnd);
		}
		this.renderTasks();
	}

	private renderTasks(): void {
		if (!this.tasksEl) return;
		const merged: KernelDesktopTaskItem[] = [];
		let seenPids: Set<number> | null = null;
		for (let i = 0; i < this.manualTasks.length; i++) {
			const t = this.manualTasks[i];
			merged.push(t);
			if (typeof t.pid === 'number') {
				if (!seenPids) seenPids = new Set<number>();
				seenPids.add(t.pid);
			}
		}

		const fallbackIcon = getWindowsEraIcon(this.profile, 'executable');
		for (const [hwnd, entry] of this.framedWindows) {
			const s = entry.surface;
			merged.push({
				id: `hwnd-${hwnd}`,
				title: s.title,
				iconUrl: s.iconUrl || fallbackIcon,
				active: s.active && !s.minimized,
				hwnd,
				onFocus: () => this.handleFramedTaskFocus(hwnd),
				onClose: () => this.closeFramedWindow(hwnd),
			});
		}

		if (this.listProcesses) {
			const procs = this.listProcesses();
			for (let i = 0; i < procs.length; i++) {
				const p = procs[i];
				if (!p.windowTitle || seenPids?.has(p.pid)) continue;
				if (!seenPids) seenPids = new Set<number>();
				seenPids.add(p.pid);
				merged.push({
					id: `pid-${p.pid}`,
					title: p.windowTitle,
					iconUrl: fallbackIcon,
					pid: p.pid,
					onFocus: this.onFocusProcess ? () => this.onFocusProcess?.(p.pid) : undefined,
				});
			}
		}

		let sig = '';
		let allExisting = this.taskButtonMap.size === merged.length;
		for (let i = 0; i < merged.length; i++) {
			const t = merged[i];
			if (i > 0) sig += '\x1e';
			sig += `${t.id}\x1f${t.title}\x1f${t.iconUrl ?? ''}\x1f${t.active ? '1' : '0'}`;
			if (allExisting && !this.taskButtonMap.has(t.id)) {
				allExisting = false;
			}
		}
		if (sig === this.lastTasksSignature && this.tasksEl.childElementCount === merged.length) {
			return;
		}
		this.lastTasksSignature = sig;

		// Reconcile taskbar buttons in place to avoid DOM thrashing and icon re-decoding on focus switches.
		if (!allExisting && this.taskButtonMap.size > 0) {
			const nextIds = new Set<string>();
			for (let i = 0; i < merged.length; i++) {
				nextIds.add(merged[i].id);
			}
			for (const [id, rec] of this.taskButtonMap) {
				if (!nextIds.has(id)) {
					if (rec.btn.parentNode === this.tasksEl) {
						this.tasksEl.removeChild(rec.btn);
					}
					this.taskButtonMap.delete(id);
				}
			}
		}

		for (let i = 0; i < merged.length; i++) {
			const task = merged[i];
			const nextActive = Boolean(task.active);
			const nextIconUrl = task.iconUrl ?? '';
			let rec = this.taskButtonMap.get(task.id);
			if (!rec) {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = nextActive ? 'w32-kdesk-taskbtn is-active' : 'w32-kdesk-taskbtn';
				btn.title = task.title;

				let img: HTMLImageElement | null = null;
				if (nextIconUrl) {
					img = createIconImg(nextIconUrl, 'w32-kdesk-taskbtn-icon');
					btn.appendChild(img);
				}

				const lbl = document.createElement('span');
				lbl.className = 'w32-kdesk-taskbtn-label';
				lbl.textContent = task.title;
				btn.appendChild(lbl);

				rec = {
					btn,
					img,
					lbl,
					task,
					active: nextActive,
					title: task.title,
					iconUrl: nextIconUrl,
				};
				const record = rec;
				bindInstantActivate(btn, () => {
					this.closeStartMenu();
					record.task.onFocus?.();
				});
				btn.addEventListener('contextmenu', (ev) => {
					const curTask = record.task;
					if (!curTask.onClose && typeof curTask.hwnd !== 'number') return;
					ev.preventDefault();
					ev.stopPropagation();
					const surfRect = this.surfaceEl?.getBoundingClientRect();
					const x = surfRect ? ev.clientX - surfRect.left : 12;
					const y = surfRect ? Math.max(8, surfRect.height - 140) : 12;
					const hwnd = curTask.hwnd;
					const entry = typeof hwnd === 'number' ? this.framedWindows.get(hwnd) : undefined;
					this.openContextMenuItems(x, y, [
						{
							label: entry?.surface.minimized ? 'Restore' : 'Focus',
							onClick: () => curTask.onFocus?.(),
						},
						...(entry && typeof hwnd === 'number'
							? [
									{
										label: 'Minimize',
										onClick: () => {
											this.dwm.updateWindow(hwnd, { minimized: true, active: false });
											this.renderTasks();
										},
									},
									{
										label: entry.surface.maximized ? 'Restore Size' : 'Maximize',
										onClick: () => {
											this.dwm.updateWindow(hwnd, {
												maximized: !entry.surface.maximized,
												minimized: false,
												active: true,
											});
											this.renderTasks();
										},
									},
								]
							: []),
						{ separator: true },
						{
							label: 'Close window',
							shortcut: 'Alt+F4',
							onClick: () => curTask.onClose?.(),
						},
					]);
				});
				this.taskButtonMap.set(task.id, rec);
				this.tasksEl.appendChild(btn);
			} else {
				rec.task = task;
				if (rec.title !== task.title) {
					rec.title = task.title;
					rec.btn.title = task.title;
					rec.lbl.textContent = task.title;
				}
				if (rec.iconUrl !== nextIconUrl) {
					rec.iconUrl = nextIconUrl;
					if (nextIconUrl) {
						if (!rec.img) {
							rec.img = createIconImg(nextIconUrl, 'w32-kdesk-taskbtn-icon');
							rec.btn.insertBefore(rec.img, rec.lbl);
						} else {
							rec.img.src = nextIconUrl;
						}
					} else if (rec.img) {
						rec.img.remove();
						rec.img = null;
					}
				}
				if (rec.active !== nextActive) {
					rec.active = nextActive;
					rec.btn.classList.toggle('is-active', nextActive);
				}
			}

			if (this.tasksEl.children && this.tasksEl.children[i] !== rec.btn) {
				this.tasksEl.appendChild(rec.btn);
			}
		}
	}
}

export function createKernelDesktop(options: KernelDesktopSessionOptions): KernelDesktopSession {
	return new KernelDesktopSession(options);
}
