// Real-EXE .vab Co-Executor for VibeNativeWinSession.
// Runs real Windows x86 PE executables from /app-bundles/index.json alongside the native
// Rust desktop in background Win32SessionWorker isolates and pushes their live RGBA32
// GDI framebuffers into WASM via setExeSurface(winId, rgba, width, height).

import type { AppBundleIndex, AppBundleIndexEntry } from '../../nt/appBundles';
import type { NtFsLike } from '../../nt/types';
import type { HleSessionToPage } from '../../nt/x86hle/hleSessionProtocol';
import type { X86HleMouseKind } from '../../nt/x86hle/runner';
import type { Win32CompatProfile } from '../../nt/x86hle/win32Hle';
import type { Win32SessionWorker } from '../win32SessionWorker';
import { resolveXpAppRoute } from './xpWasmAppRouter';

export type CoExecEventType = 'open' | 'pointer' | 'key' | 'resize' | 'close';

export interface CoExecOpenEvent {
	type: 'open';
	winId: number;
	exe: string;
	bundleId?: string;
	edition?: string;
	width?: number;
	height?: number;
	args?: string[];
	commandLine?: string;
}

export interface CoExecPointerEvent {
	type: 'pointer';
	winId: number;
	kind?: X86HleMouseKind | 'down' | 'up' | 'dblclick' | 'wheel';
	x: number;
	y: number;
	buttons?: number;
	button?: number;
	deltaY?: number;
}

export interface CoExecKeyEvent {
	type: 'key';
	winId: number;
	kind?: 'down' | 'up' | 'char';
	keyCode?: number;
	scancode?: number;
	vk?: number;
	pressed?: boolean;
	char?: string;
	lParam?: number;
}

export interface CoExecResizeEvent {
	type: 'resize';
	winId: number;
	width: number;
	height: number;
}

export interface CoExecCloseEvent {
	type: 'close';
	winId: number;
}

export type CoExecEvent =
	| CoExecOpenEvent
	| CoExecPointerEvent
	| CoExecKeyEvent
	| CoExecResizeEvent
	| CoExecCloseEvent;

export interface CoExecResolvedBundle {
	bundleKey: string;
	entry: AppBundleIndexEntry;
	exeName: string;
	stem: string;
	targetEdition: string;
	isVapp: boolean;
}

export type CoExecSessionStatus = 'resolving' | 'booting' | 'running' | 'fallback' | 'error' | 'closed';

export const PROVISIONAL_FAKE_IMPL = 'PROVISIONAL_FAKE_IMPL' as const;
export type ExeImplementationStatus = typeof PROVISIONAL_FAKE_IMPL | 'LOCKSTEP_VERIFIED';

export const VIBEDOS_BUGCHECK_STOP_CODE = '0x000000E7' as const;
export const VIBEDOS_BUGCHECK_NAME = 'EXE_PARITY_DIVERGENCE' as const;

export type DivergenceKind = 'ui' | 'api' | 'state';

export interface VibeDosBugCheck {
	readonly id: string;
	readonly stopCode: typeof VIBEDOS_BUGCHECK_STOP_CODE;
	readonly bugCheckName: typeof VIBEDOS_BUGCHECK_NAME;
	readonly exeName: string;
	readonly winId: number;
	readonly routineName: string;
	readonly divergenceKind: DivergenceKind;
	readonly divergenceScore: number;
	readonly expectedTrace: string;
	readonly actualTrace: string;
	readonly implementationStatus: ExeImplementationStatus;
	readonly timestampMs: number;
	pushedPast: boolean;
}

export interface RoutineDivergenceStat {
	exeName: string;
	routineName: string;
	divergenceKind: DivergenceKind;
	count: number;
	maxScore: number;
	totalScore: number;
	pushedPastCount: number;
	lastExpectedTrace: string;
	lastActualTrace: string;
}

export interface ParityUiSurfaceSample {
	width: number;
	height: number;
	rgba: Uint8Array;
	routineName?: string;
}

export interface ParityApiTraceSample {
	routineName: string;
	expectedCalls: readonly string[];
	actualCalls: readonly string[];
}

export interface ParityStateSample {
	routineName: string;
	expectedState: string;
	actualState: string;
	divergenceScore?: number;
}

export interface ExeLockstepTarget {
	readonly exe: string;
	readonly displayName: string;
	readonly aliases: readonly string[];
	readonly implementationStatus: ExeImplementationStatus;
	readonly bundleFallbacks: readonly string[];
	readonly trackedRoutines: readonly string[];
}

// Core OS compositor processes that run on our 1:1 Rust port as primary
// instead of spawning a background x86 Win32SessionWorker instance.
// explorer.exe runs as real_exe_primary using the optimized x86 HLE worker.
export const RUST_PORT_PRIMARY_SHELL_EXES: ReadonlySet<string> = new Set([
	'dwm.exe',
]);

export function isRustPortPrimaryExe(exe: string): boolean {
	const base = String(exe || '')
		.trim()
		.toLowerCase()
		.replace(/^.*[/\\]/, '');
	if (!base) return false;
	return RUST_PORT_PRIMARY_SHELL_EXES.has(base) || RUST_PORT_PRIMARY_SHELL_EXES.has(`${base}.exe`);
}

// Every fake/reimplemented Windows app starts explicitly marked PROVISIONAL_FAKE_IMPL
// until real-EXE lockstep parity passes with zero unresolved divergences.
export const CORE_LOCKSTEP_EXE_TARGETS: readonly ExeLockstepTarget[] = [
	{
		exe: 'msedge.exe',
		displayName: 'Microsoft Edge',
		aliases: ['edge', 'msedge', 'microsoftedge', 'microsoftedgecp'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win10-msedge@win10'],
		trackedRoutines: [
			'EdgeChrome::PaintTitleBarAndTabStrip',
			'EdgeOmnibox::LayoutAndRenderAddressBar',
			'EdgeTabs::RenderTabButtonsAndCloseHitTest',
			'EdgeToolbar::RenderProfileIconAndAvatar',
			'EdgeFavoritesBar::RenderBookmarksStrip',
			'EdgeWebView::NavigateAndCompositePage',
			'Win32::CreateWindowExW',
			'Win32::DwmExtendFrameIntoClientArea',
		],
	},
	{
		exe: 'explorer.exe',
		displayName: 'Windows Explorer',
		aliases: ['explorer'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: [],
		trackedRoutines: [
			'ExplorerShell::RenderTaskbarAndStartButton',
			'ExplorerView::RenderFolderListView',
			'Shell32::SHGetFileInfoW',
			'Win32::CreateWindowExW',
		],
	},
	{
		exe: 'notepad.exe',
		displayName: 'Notepad',
		aliases: ['notepad'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win10-notepad@win10', 'win7-notepad@win7', 'win2k-notepad@winxp'],
		trackedRoutines: [
			'NotepadEdit::RenderClientEditControl',
			'NotepadMenu::DispatchMenuCommand',
			'User32::CreateWindowExW(EDIT)',
		],
	},
	{
		exe: 'calc.exe',
		displayName: 'Calculator',
		aliases: ['calc', 'calculator'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win7-calc@win7', 'win2k-calc@winxp'],
		trackedRoutines: [
			'CalcDisplay::RenderDigitReadout',
			'CalcKeypad::HitTestAndDispatchButton',
			'User32::DialogBoxParamW',
		],
	},
	{
		exe: 'mspaint.exe',
		displayName: 'Paint',
		aliases: ['mspaint', 'paint', 'pbrush'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['winxp-mspaint@winxp'],
		trackedRoutines: [
			'MsPaintCanvas::BitBltSurface',
			'MsPaintToolbox::RenderToolPalette',
			'Gdi32::StretchDIBits',
		],
	},
	{
		exe: 'taskmgr.exe',
		displayName: 'Task Manager',
		aliases: ['taskmgr'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win2k-taskmgr@winxp'],
		trackedRoutines: [
			'TaskMgr::RenderProcessListView',
			'TaskMgr::RenderPerformanceGraphs',
			'NtDll::NtQuerySystemInformation',
		],
	},
	{
		exe: 'cmd.exe',
		displayName: 'Command Prompt',
		aliases: ['cmd', 'command'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win10-cmd@win10', 'win7-cmd@win7', 'winxp-cmd@winxp'],
		trackedRoutines: [
			'ConHost::RenderTextBufferCells',
			'Kernel32::WriteConsoleW',
			'Kernel32::ReadConsoleInputW',
		],
	},
	{
		exe: 'control.exe',
		displayName: 'Control Panel',
		aliases: ['control', 'controlpanel'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: [],
		trackedRoutines: [
			'ControlPanel::RenderCategoryView',
			'ControlPanel::InvokeCplApplet',
			'Shell32::Control_RunDLLW',
		],
	},
	{
		exe: 'regedit.exe',
		displayName: 'Registry Editor',
		aliases: ['regedit'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win2k-regedit@winxp'],
		trackedRoutines: [
			'RegEdit::RenderKeyTreeView',
			'RegEdit::RenderValueListView',
			'Advapi32::RegEnumKeyExW',
		],
	},
	{
		exe: 'wordpad.exe',
		displayName: 'WordPad',
		aliases: ['wordpad', 'write'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['winxp-wordpad@winxp'],
		trackedRoutines: [
			'WordPad::RenderRichEditDocument',
			'WordPad::RenderFormatToolbar',
			'Riched20::CreateTextServices',
		],
	},
	{
		exe: 'iexplore.exe',
		displayName: 'Internet Explorer',
		aliases: ['iexplore', 'internet-explorer'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: [],
		trackedRoutines: [
			'IEFrame::RenderToolbarAndAddressBar',
			'MsHtml::LayoutAndPaintDocument',
			'WinInet::InternetOpenUrlW',
		],
	},
	{
		exe: 'devcpp.exe',
		displayName: 'Dev-C++',
		aliases: ['devcpp', 'dev-cpp'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['vapp-dev-cpp@win2k'],
		trackedRoutines: ['DevCpp::RenderIdeWorkspace', 'User32::DispatchMessageW'],
	},
	{
		exe: 'notepad++.exe',
		displayName: 'Notepad++',
		aliases: ['notepad++', 'notepadpp', 'npp'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['vapp-notepadpp@win2k'],
		trackedRoutines: ['Scintilla::PaintEditorSurface', 'User32::DispatchMessageW'],
	},
	{
		exe: 'audacity.exe',
		displayName: 'Audacity',
		aliases: ['audacity'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['vapp-audacity@win2k'],
		trackedRoutines: ['Audacity::RenderWaveformTrack', 'WinMm::waveOutOpen'],
	},
	{
		exe: 'winmine.exe',
		displayName: 'Minesweeper',
		aliases: ['winmine', 'minesweeper'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win2k-winmine@winxp'],
		trackedRoutines: ['WinMine::RenderMineGrid', 'Gdi32::BitBlt'],
	},
	{
		exe: 'freecell.exe',
		displayName: 'FreeCell',
		aliases: ['freecell'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win2k-freecell@winxp'],
		trackedRoutines: ['FreeCell::RenderCardTable', 'Cards::cdtDrawExt'],
	},
	{
		exe: 'charmap.exe',
		displayName: 'Character Map',
		aliases: ['charmap'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['winxp-charmap@winxp'],
		trackedRoutines: ['CharMap::RenderGlyphGrid', 'Gdi32::ExtTextOutW'],
	},
	{
		exe: 'sol.exe',
		displayName: 'Solitaire',
		aliases: ['sol', 'solitaire'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['win2k-sol@winxp'],
		trackedRoutines: ['Sol::RenderCardTable', 'Cards::cdtDrawExt'],
	},
	{
		exe: 'sndvol32.exe',
		displayName: 'Volume Control',
		aliases: ['sndvol32', 'sndvol'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['winxp-sndvol32@winxp'],
		trackedRoutines: ['SndVol32::RenderMixerSliders', 'WinMm::mixerGetControlDetailsW'],
	},
	{
		exe: 'winver.exe',
		displayName: 'About Windows',
		aliases: ['winver'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['winxp-winver@winxp'],
		trackedRoutines: ['Shell32::ShellAboutW'],
	},
	{
		exe: 'dxdiag.exe',
		displayName: 'DirectX Diagnostic Tool',
		aliases: ['dxdiag'],
		implementationStatus: PROVISIONAL_FAKE_IMPL,
		bundleFallbacks: ['winxp-dxdiag@winxp'],
		trackedRoutines: ['DxDiag::RenderSystemTab', 'User32::PropertySheetW'],
	},
];

export function getExeLockstepTarget(exe: string): ExeLockstepTarget | null {
	const cleaned = exe.trim().replace(/^["']|["']$/g, '');
	const base = (cleaned.split(/[\\/]/).pop() ?? cleaned).toLowerCase();
	const rawStem = base.replace(/\.(exe|com|msc|cpl|bat|cmd)$/i, '');
	for (const target of CORE_LOCKSTEP_EXE_TARGETS) {
		if (target.exe.toLowerCase() === base || target.aliases.includes(rawStem)) {
			return target;
		}
	}
	return null;
}

export function isProvisionalFakeImpl(exe: string): boolean {
	const target = getExeLockstepTarget(exe);
	// Assume every Windows EXE is a provisional fake implementation until verified by lockstep.
	return target ? target.implementationStatus === PROVISIONAL_FAKE_IMPL : true;
}

export function computeSurfaceDivergenceMae(
	aRgba: Uint8Array,
	aW: number,
	aH: number,
	bRgba: Uint8Array,
	bW: number,
	bH: number
): { mae: number; changedPixelRatio: number; comparedPixels: number } {
	const ow = Math.min(aW, bW);
	const oh = Math.min(aH, bH);
	if (ow <= 0 || oh <= 0 || aRgba.byteLength === 0 || bRgba.byteLength === 0) {
		return { mae: 0, changedPixelRatio: 0, comparedPixels: 0 };
	}
	let totalAbs = 0;
	let totalPx = 0;
	let changedPx = 0;
	for (let y = 0; y < oh; y++) {
		const aRow = y * aW * 4;
		const bRow = y * bW * 4;
		for (let x = 0; x < ow; x++) {
			const ao = aRow + x * 4;
			const bo = bRow + x * 4;
			if (ao + 3 >= aRgba.byteLength || bo + 3 >= bRgba.byteLength) continue;
			const dr = Math.abs(aRgba[ao]! - bRgba[bo]!);
			const dg = Math.abs(aRgba[ao + 1]! - bRgba[bo + 1]!);
			const db = Math.abs(aRgba[ao + 2]! - bRgba[bo + 2]!);
			const da = Math.abs(aRgba[ao + 3]! - bRgba[bo + 3]!);
			totalAbs += dr + dg + db + da;
			totalPx++;
			if (dr > 4 || dg > 4 || db > 4 || da > 4) {
				changedPx++;
			}
		}
	}
	return {
		mae: totalPx > 0 ? Number((totalAbs / (totalPx * 4)).toFixed(4)) : 0,
		changedPixelRatio: totalPx > 0 ? Number((changedPx / totalPx).toFixed(5)) : 0,
		comparedPixels: totalPx,
	};
}

export interface CoExecBackendHandle {
	sendPointer(ev: CoExecPointerEvent): void;
	sendKey(ev: CoExecKeyEvent): void;
	resize(width: number, height: number): void;
	dispose(): void;
}

export interface CoExecBackendSpawnRequest {
	winId: number;
	resolved: CoExecResolvedBundle;
	event: CoExecOpenEvent;
	guestEdition?: string;
	onFrame: (rgba: Uint8Array, width: number, height: number) => void;
	onExit: (code: number) => void;
	onError: (message: string) => void;
}

export interface CoExecExeSession {
	readonly winId: number;
	readonly exe: string;
	readonly edition: string;
	readonly requestedBundleId?: string;
	implementationStatus: ExeImplementationStatus;
	bundleKey: string | null;
	status: CoExecSessionStatus;
	width: number;
	height: number;
	framesReceived: number;
	divergenceCount: number;
	lastError: string | null;
	disposed: boolean;
}

export interface VibeExeCoExecutorOptions {
	enabled?: boolean;
	strictParityMode?: boolean;
	uiMaeThreshold?: number;
	edition?: string;
	onSurface: (winId: number, rgba: Uint8Array, width: number, height: number) => void;
	onClearSurface?: (winId: number) => void;
	onError?: (winId: number, exe: string, message: string) => void;
	onShellExecute?: (command: string) => boolean;
	onBugCheck?: (bugCheck: VibeDosBugCheck) => void;
	onBugCheckPushedPast?: (bugCheck: VibeDosBugCheck) => void;
	loadBundleIndex?: () => Promise<AppBundleIndex | null>;
	openBundle?: (bundleKey: string) => Promise<boolean>;
	spawnBackend?: (req: CoExecBackendSpawnRequest) => Promise<CoExecBackendHandle | null>;
}

interface InternalCoExecSession extends CoExecExeSession {
	backend: CoExecBackendHandle | null;
	pendingInputs: Array<CoExecPointerEvent | CoExecKeyEvent | CoExecResizeEvent>;
	bootPromise: Promise<void> | null;
}

const MAX_PENDING_INPUTS = 64;

// Built-in Windows executables that must run natively inside the guest VM rather than being
// hijacked into fake vapp-* replacement bundles.
const REAL_WINDOWS_BUILTIN_STEMS = new Set([
	'iexplore',
	'internet-explorer',
	'msedge',
	'edge',
	'microsoftedge',
	'microsoftedgecp',
	'notepad',
	'calc',
	'calculator',
	'mspaint',
	'paint',
	'pbrush',
	'taskmgr',
	'cmd',
	'command',
	'explorer',
	'regedit',
	'wordpad',
	'write',
	'control',
	'controlpanel',
	'winver',
	'dxdiag',
	'sndvol32',
	'sndvol',
	'winmine',
	'minesweeper',
	'freecell',
	'sol',
	'solitaire',
	'charmap',
]);

// Canonical stem aliases from common Windows executable names to /app-bundles/index.json stems.
const EXE_STEM_ALIASES: Readonly<Record<string, string>> = {
	devcpp: 'dev-cpp',
	'dev-c++': 'dev-cpp',
	'notepad++': 'notepadpp',
	npp: 'notepadpp',
	pwsh: 'powershell',
	snip: 'snippingtool',
	mplayer: 'mplay32',
	wmplayer: 'windows-media-player',
	write: 'wordpad',
	doukutsu: 'cavestory',
	ski32: 'skifree',
	ida: 'idafree',
	idaq: 'idafree',
	idag: 'idafree',
	winzip32: 'winzip',
	foxitreader: 'foxit',
	sndvol: 'sndvol32',
	paint: 'mspaint',
	pbrush: 'mspaint',
	winhlp32: 'help',
	msimn: 'outlook-express',
	conf: 'netmeeting',
	hypertrm: 'hypertrm',
	msmsgs: 'messenger',
};

const EDITION_FALLBACK_ORDER: readonly string[] = [
	'winxp',
	'win2k',
	'win7',
	'win10',
	'win11',
	'winme',
	'win98',
	'win95',
	'winnt4',
	'winnt351',
];

function normalizeEditionSlug(raw: string | undefined): string {
	const s = (raw ?? '').trim().toLowerCase();
	if (!s) return 'winxp';
	if (s.includes('win11') || s.includes('tiny11')) return 'win11';
	if (s.includes('win10') || s.includes('tiny10')) return 'win10';
	if (s.includes('win81') || s.includes('tiny81') || s.includes('win8')) return 'win81';
	if (s.includes('win7') || s.includes('tiny7') || s.includes('vista')) return 'win7';
	if (s.includes('winxp') || s === 'xp') return 'winxp';
	if (s.includes('win2k') || s.includes('2000')) return 'win2k';
	if (s.includes('winme')) return 'winme';
	if (s.includes('win98')) return 'win98';
	if (s.includes('win95')) return 'win95';
	if (s.includes('winnt4') || s.includes('nt4')) return 'winnt4';
	if (s.includes('win31') || s.includes('win3.1') || s === '3.1') return 'win31';
	return s;
}

function buildEditionFallbackList(edition?: string): string[] {
	const primary = normalizeEditionSlug(edition);
	const list: string[] = [primary];
	if (primary === 'win81') {
		list.push('win7');
	}
	for (const ed of EDITION_FALLBACK_ORDER) {
		if (!list.includes(ed)) list.push(ed);
	}
	return list;
}

function extractExeBaseAndStem(rawExe: string): { exeName: string; stem: string } {
	const cleaned = rawExe.trim().replace(/^["']|["']$/g, '');
	const base = (cleaned.split(/[\\/]/).pop() ?? cleaned).toLowerCase();
	const rawStem = base.replace(/\.(exe|com|msc|cpl|bat|cmd)$/i, '');
	const stem = EXE_STEM_ALIASES[rawStem] ?? rawStem;
	const exeName = base.includes('.') ? base : `${rawStem || stem}.exe`;
	return { exeName, stem };
}

function editionFromBundleKey(bundleKey: string, fallback: string): string {
	const at = bundleKey.indexOf('@');
	if (at < 0) return fallback;
	const suffix = bundleKey.slice(at + 1).toLowerCase();
	const match = /^(win\d+[a-z0-9]*|winxp|win2k|winme|winnt\d+)/.exec(suffix);
	return match ? match[1]! : fallback;
}

/**
 * Resolves a Windows executable name, optional explicit bundleId, and guest edition
 * against `/app-bundles/index.json` with deterministic edition fallbacks
 * (requested edition -> winxp -> win2k -> win7 -> ...).
 */
export function resolveExeBundle(
	exe: string,
	bundleId: string | undefined,
	edition: string | undefined,
	index: AppBundleIndex | null
): CoExecResolvedBundle | null {
	const bundles = index?.bundles;
	if (!bundles) return null;

	const keys = Object.keys(bundles);
	const keyByLower = new Map<string, string>();
	for (const k of keys) keyByLower.set(k.toLowerCase(), k);

	const { exeName, stem } = extractExeBaseAndStem(exe);

	// 1. Explicit bundleId takes precedence if present in the index.
	if (bundleId && bundleId.trim()) {
		const trimmedId = bundleId.trim();
		const exactKey = bundles[trimmedId] ? trimmedId : keyByLower.get(trimmedId.toLowerCase());
		if (exactKey && bundles[exactKey]) {
			return {
				bundleKey: exactKey,
				entry: bundles[exactKey]!,
				exeName,
				stem,
				targetEdition: editionFromBundleKey(exactKey, normalizeEditionSlug(edition)),
				isVapp: exactKey.toLowerCase().startsWith('vapp-'),
			};
		}
	}

	if (!stem) return null;

	// If exe itself is already a bundle key (e.g. "vapp-dev-cpp@win2k" or "win7-calc@win7").
	const directKey = keyByLower.get(exe.trim().toLowerCase());
	if (directKey && bundles[directKey]) {
		return {
			bundleKey: directKey,
			entry: bundles[directKey]!,
			exeName,
			stem,
			targetEdition: editionFromBundleKey(directKey, normalizeEditionSlug(edition)),
			isVapp: directKey.toLowerCase().startsWith('vapp-'),
		};
	}

	const editions = buildEditionFallbackList(edition);
	const isBuiltinWindowsExe = REAL_WINDOWS_BUILTIN_STEMS.has(stem);

	// 2. Edition-ordered match: exact inbox bundle -> cross-edition inbox -> vapp bundle (non-builtin only).
	for (const ed of editions) {
		const exactInbox = keyByLower.get(`${ed}-${stem}@${ed}`);
		if (exactInbox && bundles[exactInbox]) {
			return {
				bundleKey: exactInbox,
				entry: bundles[exactInbox]!,
				exeName,
				stem,
				targetEdition: editionFromBundleKey(exactInbox, ed),
				isVapp: false,
			};
		}
		const prefixInbox = `${ed}-${stem}@`;
		const crossInbox = keys.find((k) => k.toLowerCase().startsWith(prefixInbox));
		if (crossInbox && bundles[crossInbox]) {
			return {
				bundleKey: crossInbox,
				entry: bundles[crossInbox]!,
				exeName,
				stem,
				targetEdition: editionFromBundleKey(crossInbox, ed),
				isVapp: false,
			};
		}
		if (!isBuiltinWindowsExe) {
			const exactVapp = keyByLower.get(`vapp-${stem}@${ed}`);
			if (exactVapp && bundles[exactVapp]) {
				return {
					bundleKey: exactVapp,
					entry: bundles[exactVapp]!,
					exeName,
					stem,
					targetEdition: editionFromBundleKey(exactVapp, ed),
					isVapp: true,
				};
			}
		}
	}

	// 3. Versioned vapp bundle fallback (e.g. vapp-blender@win2k-1.60, vapp-skifree@win32-freeware).
	if (!isBuiltinWindowsExe) {
		const vappPrefix = `vapp-${stem}@`;
		const anyVapp = keys.find((k) => k.toLowerCase().startsWith(vappPrefix));
		if (anyVapp && bundles[anyVapp]) {
			return {
				bundleKey: anyVapp,
				entry: bundles[anyVapp]!,
				exeName,
				stem,
				targetEdition: editionFromBundleKey(anyVapp, normalizeEditionSlug(edition)),
				isVapp: true,
			};
		}
	}

	// 4. Any remaining inbox bundle for this stem across editions.
	const suffixToken = `-${stem}@`;
	const anyInbox = keys.find((k) => {
		const lower = k.toLowerCase();
		return !lower.startsWith('vapp-') && lower.includes(suffixToken);
	});
	if (anyInbox && bundles[anyInbox]) {
		return {
			bundleKey: anyInbox,
			entry: bundles[anyInbox]!,
			exeName,
			stem,
			targetEdition: editionFromBundleKey(anyInbox, normalizeEditionSlug(edition)),
			isVapp: false,
		};
	}

	// 5. Lockstep target fallback bundles (never hijack built-in Windows EXEs into vapp-*).
	const target = getExeLockstepTarget(exe);
	if (target) {
		for (const fbKey of target.bundleFallbacks) {
			if (isBuiltinWindowsExe && fbKey.toLowerCase().startsWith('vapp-')) continue;
			const matched = bundles[fbKey] ? fbKey : keyByLower.get(fbKey.toLowerCase());
			if (matched && bundles[matched]) {
				return {
					bundleKey: matched,
					entry: bundles[matched]!,
					exeName,
					stem,
					targetEdition: editionFromBundleKey(matched, normalizeEditionSlug(edition)),
					isVapp: matched.toLowerCase().startsWith('vapp-'),
				};
			}
		}
	}

	// 6. Static bundled Win32 apps/games (DOOM, Roblox Studio, Roblox Player).
	const lowerBundle = bundleId?.trim().toLowerCase() ?? '';
	if (
		stem === 'roblox-studio' ||
		stem === 'robloxstudiobeta' ||
		stem === 'robloxstudiolauncherbeta' ||
		stem === 'robloxstudiolauncher' ||
		stem === 'roblox-studio-beta' ||
		lowerBundle === 'roblox-studio' ||
		lowerBundle === 'robloxstudiobeta.exe' ||
		lowerBundle === 'vapp-roblox-studio'
	) {
		return {
			bundleKey: 'static-win32:roblox-studio',
			entry: {
				url: '/roblox-studio/RobloxStudioBeta.exe',
				bytes: 0,
				sha256: '',
				entries: 1,
			},
			exeName: 'RobloxStudioBeta.exe',
			stem: 'roblox-studio',
			targetEdition: normalizeEditionSlug(edition),
			isVapp: false,
		};
	}
	if (
		stem === 'roblox-player' ||
		stem === 'robloxplayerbeta' ||
		stem === 'robloxplayerlauncher' ||
		stem === 'roblox-player-beta' ||
		lowerBundle === 'roblox-player' ||
		lowerBundle === 'robloxplayerbeta.exe' ||
		lowerBundle === 'vapp-roblox-player'
	) {
		return {
			bundleKey: 'static-win32:roblox-player',
			entry: {
				url: '/roblox-player/RobloxPlayerBeta.exe',
				bytes: 0,
				sha256: '',
				entries: 1,
			},
			exeName: 'RobloxPlayerBeta.exe',
			stem: 'roblox-player',
			targetEdition: normalizeEditionSlug(edition),
			isVapp: false,
		};
	}
	if (
		stem === 'doom' ||
		stem === 'freedoom' ||
		stem === 'game-doom-win32' ||
		lowerBundle === 'doom.exe' ||
		lowerBundle === 'doom' ||
		lowerBundle === 'game-doom-win32'
	) {
		return {
			bundleKey: 'static-win32:doom.exe',
			entry: {
				url: '/win32-games/doom/doom.exe',
				bytes: 0,
				sha256: '',
				entries: 2,
			},
			exeName: 'doom.exe',
			stem: 'doom',
			targetEdition: normalizeEditionSlug(edition),
			isVapp: false,
		};
	}

	return null;
}

function asFiniteInt(value: unknown, fallback = 0): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

/**
 * Normalizes raw event objects polled from WASM (accepting either camelCase or snake_case fields).
 */
export function normalizeCoExecEvent(raw: unknown): CoExecEvent | null {
	if (!raw || typeof raw !== 'object') return null;
	const rec = raw as Record<string, unknown>;
	const typeRaw = typeof rec.type === 'string' ? rec.type.trim().toLowerCase() : '';
	const winId = asFiniteInt(rec.winId ?? rec.win_id, -1);
	if (winId < 0) return null;

	switch (typeRaw) {
		case 'open': {
			const exe = typeof rec.exe === 'string' ? rec.exe.trim() : '';
			if (!exe) return null;
			const bundleId =
				typeof rec.bundleId === 'string'
					? rec.bundleId
					: typeof rec.bundle_id === 'string'
						? rec.bundle_id
						: undefined;
			const edition = typeof rec.edition === 'string' ? rec.edition : undefined;
			const width = typeof rec.width === 'number' && rec.width > 0 ? Math.trunc(rec.width) : undefined;
			const height = typeof rec.height === 'number' && rec.height > 0 ? Math.trunc(rec.height) : undefined;
			const commandLine =
				typeof rec.commandLine === 'string'
					? rec.commandLine
					: typeof rec.command_line === 'string'
						? rec.command_line
						: undefined;
			const args = Array.isArray(rec.args) ? rec.args.map((a) => String(a)) : undefined;
			return { type: 'open', winId, exe, bundleId, edition, width, height, args, commandLine };
		}
		case 'pointer': {
			const x = asFiniteInt(rec.x, 0);
			const y = asFiniteInt(rec.y, 0);
			const buttons = typeof rec.buttons === 'number' ? rec.buttons | 0 : undefined;
			const button = typeof rec.button === 'number' ? rec.button | 0 : undefined;
			// Rust native_win.rs emits "action" ("down" | "up" | "move" | "dblclick" | "wheel"),
			// while TS callers may emit "kind". Accept both so mouse clicks are never dropped.
			const rawKind =
				typeof rec.kind === 'string' && rec.kind.trim()
					? rec.kind.trim().toLowerCase()
					: typeof rec.action === 'string' && rec.action.trim()
						? rec.action.trim().toLowerCase()
						: undefined;
			const kind = rawKind as CoExecPointerEvent['kind'];
			const deltaY =
				typeof rec.deltaY === 'number'
					? rec.deltaY
					: typeof rec.delta_y === 'number'
						? rec.delta_y
						: typeof rec.notches === 'number'
							? rec.notches * 120
							: undefined;
			return { type: 'pointer', winId, kind, x, y, buttons, button, deltaY };
		}
		case 'key': {
			const kind =
				rec.kind === 'down' || rec.kind === 'up' || rec.kind === 'char'
					? rec.kind
					: typeof rec.pressed === 'boolean'
						? rec.pressed
							? 'down'
							: 'up'
						: 'down';
			const keyCode =
				typeof rec.keyCode === 'number'
					? rec.keyCode | 0
					: typeof rec.key_code === 'number'
						? rec.key_code | 0
						: typeof rec.vk === 'number'
							? rec.vk | 0
							: undefined;
			const scancode = typeof rec.scancode === 'number' ? rec.scancode | 0 : undefined;
			const pressed = typeof rec.pressed === 'boolean' ? rec.pressed : kind !== 'up';
			const char = typeof rec.char === 'string' ? rec.char : undefined;
			const lParam =
				typeof rec.lParam === 'number'
					? rec.lParam | 0
					: typeof rec.l_param === 'number'
						? rec.l_param | 0
						: undefined;
			return { type: 'key', winId, kind, keyCode, scancode, vk: keyCode, pressed, char, lParam };
		}
		case 'resize': {
			const width = asFiniteInt(rec.width, 0);
			const height = asFiniteInt(rec.height, 0);
			if (width <= 0 || height <= 0) return null;
			return { type: 'resize', winId, width, height };
		}
		case 'close':
			return { type: 'close', winId };
		default:
			return null;
	}
}

export function parseCoExecEventsJson(eventsJson: string | null | undefined): CoExecEvent[] {
	if (!eventsJson) return [];
	const trimmed = eventsJson.trim();
	if (!trimmed) return [];
	try {
		const parsed = JSON.parse(trimmed) as unknown;
		const rawList = Array.isArray(parsed)
			? parsed
			: parsed && typeof parsed === 'object' && Array.isArray((parsed as { events?: unknown[] }).events)
				? (parsed as { events: unknown[] }).events
				: [parsed];
		const out: CoExecEvent[] = [];
		for (const item of rawList) {
			const ev = normalizeCoExecEvent(item);
			if (ev) out.push(ev);
		}
		return out;
	} catch {
		return [];
	}
}

export function compatProfileForEdition(edition: string): Win32CompatProfile {
	switch (normalizeEditionSlug(edition)) {
		case 'win31':
		case 'win95':
			return 'win95';
		case 'win98':
			return 'win98';
		case 'winme':
			return 'winme';
		case 'winnt4':
			return 'winnt4';
		case 'win2k':
			return 'win2k';
		case 'win7':
			return 'win7';
		case 'win81':
			return 'win81';
		case 'win10':
			return 'win10';
		case 'win11':
			return 'win11';
		case 'winxp':
		default:
			return 'winxp';
	}
}

function pointerEventToMouseKind(ev: CoExecPointerEvent): X86HleMouseKind {
	if (
		ev.kind === 'move' ||
		ev.kind === 'ldown' ||
		ev.kind === 'lup' ||
		ev.kind === 'rdown' ||
		ev.kind === 'rup' ||
		ev.kind === 'mdown' ||
		ev.kind === 'mup'
	) {
		return ev.kind;
	}
	if (ev.kind === 'down') {
		if (ev.button === 2) return 'rdown';
		if (ev.button === 1) return 'mdown';
		if (ev.button === undefined && typeof ev.buttons === 'number') {
			if ((ev.buttons & 4) !== 0) return 'mdown';
			if ((ev.buttons & 2) !== 0) return 'rdown';
		}
		return 'ldown';
	}
	if (ev.kind === 'up') {
		if (ev.button === 2) return 'rup';
		if (ev.button === 1) return 'mup';
		return 'lup';
	}
	return 'move';
}

// Complete Set-1 PS/2 scancode to Win32 Virtual-Key (VK_*) translation so both
// key-down and key-up events from vibe-wasm forward exact VK codes to Win32SessionWorker.
const SCANCODE_TO_VK: Readonly<Record<number, number>> = {
	0x01: 0x1b, // Escape
	0x02: 0x31, // 1
	0x03: 0x32, // 2
	0x04: 0x33, // 3
	0x05: 0x34, // 4
	0x06: 0x35, // 5
	0x07: 0x36, // 6
	0x08: 0x37, // 7
	0x09: 0x38, // 8
	0x0a: 0x39, // 9
	0x0b: 0x30, // 0
	0x0c: 0xbd, // OEM_MINUS
	0x0d: 0xbb, // OEM_PLUS
	0x0e: 0x08, // Backspace
	0x0f: 0x09, // Tab
	0x10: 0x51, // Q
	0x11: 0x57, // W
	0x12: 0x45, // E
	0x13: 0x52, // R
	0x14: 0x54, // T
	0x15: 0x59, // Y
	0x16: 0x55, // U
	0x17: 0x49, // I
	0x18: 0x4f, // O
	0x19: 0x50, // P
	0x1a: 0xdb, // OEM_4 ([)
	0x1b: 0xdd, // OEM_6 (])
	0x1c: 0x0d, // Enter
	0x1d: 0x11, // Control
	0x1e: 0x41, // A
	0x1f: 0x53, // S
	0x20: 0x44, // D
	0x21: 0x46, // F
	0x22: 0x47, // G
	0x23: 0x48, // H
	0x24: 0x4a, // J
	0x25: 0x4b, // K
	0x26: 0x4c, // L
	0x27: 0xba, // OEM_1 (;)
	0x28: 0xde, // OEM_7 (')
	0x29: 0xc0, // OEM_3 (`)
	0x2a: 0x10, // Shift
	0x2b: 0xdc, // OEM_5 (\)
	0x2c: 0x5a, // Z
	0x2d: 0x58, // X
	0x2e: 0x43, // C
	0x2f: 0x56, // V
	0x30: 0x42, // B
	0x31: 0x4e, // N
	0x32: 0x4d, // M
	0x33: 0xbc, // OEM_COMMA
	0x34: 0xbe, // OEM_PERIOD
	0x35: 0xbf, // OEM_2 (/)
	0x36: 0x10, // Right Shift
	0x37: 0x6a, // Multiply
	0x38: 0x12, // Alt
	0x39: 0x20, // Space
	0x3a: 0x14, // CapsLock
	0x3b: 0x70, // F1
	0x3c: 0x71, // F2
	0x3d: 0x72, // F3
	0x3e: 0x73, // F4
	0x3f: 0x74, // F5
	0x40: 0x75, // F6
	0x41: 0x76, // F7
	0x42: 0x77, // F8
	0x43: 0x78, // F9
	0x44: 0x79, // F10
	0x47: 0x24, // Home
	0x48: 0x26, // Up
	0x49: 0x21, // PageUp
	0x4a: 0x6d, // Subtract
	0x4b: 0x25, // Left
	0x4d: 0x27, // Right
	0x4e: 0x6b, // Add
	0x4f: 0x23, // End
	0x50: 0x28, // Down
	0x51: 0x22, // PageDown
	0x52: 0x2d, // Insert
	0x53: 0x2e, // Delete
	0x57: 0x7a, // F11
	0x58: 0x7b, // F12
};

export function resolveWin32KeyCode(ev: CoExecKeyEvent): number {
	if (typeof ev.keyCode === 'number' && ev.keyCode > 0) return ev.keyCode;
	if (typeof ev.vk === 'number' && ev.vk > 0) return ev.vk;
	if (typeof ev.scancode === 'number') {
		const low = ev.scancode & 0x7f;
		if (SCANCODE_TO_VK[low] !== undefined) return SCANCODE_TO_VK[low]!;
	}
	if (ev.char && ev.char.length > 0) {
		const code = ev.char.charCodeAt(0);
		if (code >= 0x61 && code <= 0x7a) return code - 0x20; // a-z -> VK_A..VK_Z
		return code;
	}
	return 0;
}

/**
 * Normalizes a real Win32 GDI DIB framebuffer so opaque RGBX frames (alpha === 0 with
 * non-zero RGB pixels) are promoted to alpha = 255 before uploading to WASM.
 * Returns null only when the entire frame is completely blank (all bytes zero).
 */
export function normalizeExeFrameRgba(
	rgba: Uint8Array,
	width: number,
	height: number
): Uint8Array | null {
	const byteLen = width * height * 4;
	if (width <= 0 || height <= 0 || rgba.byteLength < byteLen) return null;
	let hasAnyRgb = false;
	let hasZeroAlphaOnRgb = false;
	let hasAnyAlpha = false;
	for (let i = 0; i < byteLen; i += 4) {
		const r = rgba[i]!;
		const g = rgba[i + 1]!;
		const b = rgba[i + 2]!;
		const a = rgba[i + 3]!;
		if (a !== 0) hasAnyAlpha = true;
		if (r !== 0 || g !== 0 || b !== 0) {
			hasAnyRgb = true;
			if (a === 0) hasZeroAlphaOnRgb = true;
		}
	}
	if (!hasAnyRgb && !hasAnyAlpha) return null;
	if (!hasZeroAlphaOnRgb && hasAnyAlpha) {
		return rgba.byteLength === byteLen ? rgba : rgba.subarray(0, byteLen);
	}
	const out = rgba.slice(0, byteLen);
	for (let i = 3; i < byteLen; i += 4) {
		out[i] = 255;
	}
	return out;
}

async function collectDirFiles(fs: NtFsLike, dirPath: string, out: Record<string, ArrayBuffer>): Promise<void> {
	let names: string[];
	try {
		names = await fs.readdir(dirPath);
	} catch {
		return;
	}
	for (const name of names) {
		const full = dirPath.endsWith('/') ? `${dirPath}${name}` : `${dirPath}/${name}`;
		try {
			const st = await fs.stat(full);
			if (st.isDirectory) continue;
			const bytes = await fs.readFileBytes(full);
			out[name] = bytes.slice().buffer;
		} catch {
			// Skip unreadable entries.
		}
	}
}

export interface Win32TreeCompositeNode {
	hwnd: number;
	parentHwnd?: number;
	className?: string;
	text?: string;
	style?: number;
	exStyle?: number;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	rect?: { left: number; top: number; right: number; bottom: number };
	visible?: boolean;
	enabled?: boolean;
	isStandardControl?: boolean;
	tabs?: { items: string[]; selectedIndex: number };
	listView?: {
		columns: Array<{ text: string; width: number }>;
		rows: string[][];
		selectedIndex: number;
	};
	treeView?: {
		nodes: Array<{ text: string; expanded?: boolean; depth?: number }>;
		selectedHItem?: number;
	};
	statusParts?: string[];
	statusPartWidths?: number[];
	listItems?: string[];
	selectedIndex?: number;
	trackbar?: { min: number; max: number; pos: number };
	children?: Win32TreeCompositeNode[];
}

export interface Win32HwndFramebuffer {
	width: number;
	height: number;
	rgba: Uint8Array;
}

type RgbTuple = readonly [number, number, number];

interface EraCompositePalette {
	face: RgbTuple;
	window: RgbTuple;
	windowText: RgbTuple;
	btnText: RgbTuple;
	grayText: RgbTuple;
	hilight: RgbTuple;
	shadow: RgbTuple;
	dkShadow: RgbTuple;
	accent: RgbTuple;
	accentText: RgbTuple;
	modernFlat: boolean;
}

export function getEraCompositePalette(edition?: string): EraCompositePalette {
	const norm = normalizeEditionSlug(edition);
	switch (norm) {
		case 'win31':
		case 'win95':
		case 'win98':
		case 'winme':
		case 'winnt4':
			return {
				face: [0xc0, 0xc0, 0xc0],
				window: [0xff, 0xff, 0xff],
				windowText: [0x00, 0x00, 0x00],
				btnText: [0x00, 0x00, 0x00],
				grayText: [0x80, 0x80, 0x80],
				hilight: [0xff, 0xff, 0xff],
				shadow: [0x80, 0x80, 0x80],
				dkShadow: [0x00, 0x00, 0x00],
				accent: [0x00, 0x00, 0x80],
				accentText: [0xff, 0xff, 0xff],
				modernFlat: false,
			};
		case 'win2k':
			return {
				face: [0xd4, 0xd0, 0xc8],
				window: [0xff, 0xff, 0xff],
				windowText: [0x00, 0x00, 0x00],
				btnText: [0x00, 0x00, 0x00],
				grayText: [0x80, 0x80, 0x80],
				hilight: [0xff, 0xff, 0xff],
				shadow: [0x80, 0x80, 0x80],
				dkShadow: [0x40, 0x40, 0x40],
				accent: [0x0a, 0x24, 0x6a],
				accentText: [0xff, 0xff, 0xff],
				modernFlat: false,
			};
		case 'win7':
			return {
				face: [0xf0, 0xf0, 0xf0],
				window: [0xff, 0xff, 0xff],
				windowText: [0x00, 0x00, 0x00],
				btnText: [0x00, 0x00, 0x00],
				grayText: [0x6d, 0x6d, 0x6d],
				hilight: [0xff, 0xff, 0xff],
				shadow: [0xa0, 0xa0, 0xa0],
				dkShadow: [0x69, 0x69, 0x69],
				accent: [0x33, 0x99, 0xff],
				accentText: [0xff, 0xff, 0xff],
				modernFlat: false,
			};
		case 'win81':
		case 'win10':
			return {
				face: [0xf0, 0xf0, 0xf0],
				window: [0xff, 0xff, 0xff],
				windowText: [0x00, 0x00, 0x00],
				btnText: [0x00, 0x00, 0x00],
				grayText: [0x6d, 0x6d, 0x6d],
				hilight: [0xff, 0xff, 0xff],
				shadow: [0xad, 0xad, 0xad],
				dkShadow: [0x7a, 0x7a, 0x7a],
				accent: [0x00, 0x78, 0xd7],
				accentText: [0xff, 0xff, 0xff],
				modernFlat: true,
			};
		case 'win11':
			return {
				face: [0xf3, 0xf3, 0xf3],
				window: [0xff, 0xff, 0xff],
				windowText: [0x1a, 0x1a, 0x1a],
				btnText: [0x1a, 0x1a, 0x1a],
				grayText: [0x76, 0x76, 0x76],
				hilight: [0xff, 0xff, 0xff],
				shadow: [0xcc, 0xcc, 0xcc],
				dkShadow: [0x8a, 0x8a, 0x8a],
				accent: [0x00, 0x67, 0xc0],
				accentText: [0xff, 0xff, 0xff],
				modernFlat: true,
			};
		case 'winxp':
		default:
			return {
				face: [0xec, 0xe9, 0xd8],
				window: [0xff, 0xff, 0xff],
				windowText: [0x00, 0x00, 0x00],
				btnText: [0x00, 0x00, 0x00],
				grayText: [0xac, 0xa8, 0x99],
				hilight: [0xff, 0xff, 0xff],
				shadow: [0xac, 0xa8, 0x99],
				dkShadow: [0x71, 0x6f, 0x64],
				accent: [0x31, 0x6a, 0xc5],
				accentText: [0xff, 0xff, 0xff],
				modernFlat: false,
			};
	}
}

// Compact 5x7 uppercase/ASCII bitmap glyphs for rasterizing standard Win32 child controls
// (BUTTON, EDIT, STATIC, COMBOBOX, LISTBOX, SysTabControl32, msctls_trackbar32, etc.)
const CTRL_FONT_5X7: Record<string, readonly number[]> = {
	' ': [0, 0, 0, 0, 0, 0, 0],
	'!': [4, 4, 4, 4, 4, 0, 4],
	'%': [17, 18, 4, 8, 17, 0, 0],
	'(': [2, 4, 8, 8, 8, 4, 2],
	')': [8, 4, 2, 2, 2, 4, 8],
	'*': [0, 4, 21, 14, 21, 4, 0],
	'+': [0, 4, 4, 31, 4, 4, 0],
	',': [0, 0, 0, 0, 4, 4, 8],
	'-': [0, 0, 0, 31, 0, 0, 0],
	'.': [0, 0, 0, 0, 0, 6, 6],
	'/': [1, 2, 2, 4, 8, 8, 16],
	'0': [14, 17, 19, 21, 25, 17, 14],
	'1': [4, 12, 4, 4, 4, 4, 14],
	'2': [14, 17, 1, 6, 8, 16, 31],
	'3': [30, 1, 1, 14, 1, 1, 30],
	'4': [2, 6, 10, 18, 31, 2, 2],
	'5': [31, 16, 30, 1, 1, 17, 14],
	'6': [14, 16, 30, 17, 17, 17, 14],
	'7': [31, 1, 2, 4, 8, 8, 8],
	'8': [14, 17, 17, 14, 17, 17, 14],
	'9': [14, 17, 17, 15, 1, 2, 12],
	':': [0, 6, 6, 0, 6, 6, 0],
	'=': [0, 0, 31, 0, 31, 0, 0],
	'?': [14, 17, 2, 4, 4, 0, 4],
	A: [14, 17, 17, 31, 17, 17, 17],
	B: [30, 17, 17, 30, 17, 17, 30],
	C: [14, 17, 16, 16, 16, 17, 14],
	D: [28, 18, 17, 17, 17, 18, 28],
	E: [31, 16, 16, 30, 16, 16, 31],
	F: [31, 16, 16, 30, 16, 16, 16],
	G: [14, 17, 16, 23, 17, 17, 15],
	H: [17, 17, 17, 31, 17, 17, 17],
	I: [14, 4, 4, 4, 4, 4, 14],
	J: [7, 2, 2, 2, 18, 18, 12],
	K: [17, 18, 20, 24, 20, 18, 17],
	L: [16, 16, 16, 16, 16, 16, 31],
	M: [17, 27, 21, 21, 17, 17, 17],
	N: [17, 25, 21, 19, 17, 17, 17],
	O: [14, 17, 17, 17, 17, 17, 14],
	P: [30, 17, 17, 30, 16, 16, 16],
	Q: [14, 17, 17, 17, 21, 18, 13],
	R: [30, 17, 17, 30, 20, 18, 17],
	S: [15, 16, 16, 14, 1, 1, 30],
	T: [31, 4, 4, 4, 4, 4, 4],
	U: [17, 17, 17, 17, 17, 17, 14],
	V: [17, 17, 17, 17, 17, 10, 4],
	W: [17, 17, 17, 21, 21, 27, 17],
	X: [17, 17, 10, 4, 10, 17, 17],
	Y: [17, 17, 10, 4, 4, 4, 4],
	Z: [31, 1, 2, 4, 8, 16, 31],
	'\\': [16, 8, 8, 4, 2, 2, 1],
	_: [0, 0, 0, 0, 0, 0, 31],
};

function fillRectRgba(
	out: Uint8Array,
	pw: number,
	ph: number,
	x: number,
	y: number,
	w: number,
	h: number,
	rgb: RgbTuple
): void {
	const x0 = Math.max(0, x | 0);
	const y0 = Math.max(0, y | 0);
	const x1 = Math.min(pw, (x + w) | 0);
	const y1 = Math.min(ph, (y + h) | 0);
	if (x0 >= x1 || y0 >= y1) return;
	const [r, g, b] = rgb;
	for (let py = y0; py < y1; py++) {
		let off = (py * pw + x0) * 4;
		for (let px = x0; px < x1; px++) {
			out[off] = r;
			out[off + 1] = g;
			out[off + 2] = b;
			out[off + 3] = 255;
			off += 4;
		}
	}
}

function drawBevelRgba(
	out: Uint8Array,
	pw: number,
	ph: number,
	x: number,
	y: number,
	w: number,
	h: number,
	sunken: boolean,
	pal: EraCompositePalette
): void {
	if (w < 2 || h < 2) return;
	if (pal.modernFlat) {
		const border = sunken ? pal.dkShadow : pal.shadow;
		fillRectRgba(out, pw, ph, x, y, w, 1, border);
		fillRectRgba(out, pw, ph, x, y + h - 1, w, 1, border);
		fillRectRgba(out, pw, ph, x, y, 1, h, border);
		fillRectRgba(out, pw, ph, x + w - 1, y, 1, h, border);
		return;
	}
	const tlOuter = sunken ? pal.shadow : pal.hilight;
	const brOuter = sunken ? pal.hilight : pal.dkShadow;
	const tlInner = sunken ? pal.dkShadow : pal.face;
	const brInner = sunken ? pal.face : pal.shadow;
	fillRectRgba(out, pw, ph, x, y, w, 1, tlOuter);
	fillRectRgba(out, pw, ph, x, y, 1, h, tlOuter);
	fillRectRgba(out, pw, ph, x, y + h - 1, w, 1, brOuter);
	fillRectRgba(out, pw, ph, x + w - 1, y, 1, h, brOuter);
	if (w >= 4 && h >= 4) {
		fillRectRgba(out, pw, ph, x + 1, y + 1, w - 2, 1, tlInner);
		fillRectRgba(out, pw, ph, x + 1, y + 1, 1, h - 2, tlInner);
		fillRectRgba(out, pw, ph, x + 1, y + h - 2, w - 2, 1, brInner);
		fillRectRgba(out, pw, ph, x + w - 2, y + 1, 1, h - 2, brInner);
	}
}

function drawCtrlTextRgba(
	out: Uint8Array,
	pw: number,
	ph: number,
	rawText: string,
	clipX: number,
	clipY: number,
	clipW: number,
	clipH: number,
	rgb: RgbTuple,
	align: 'left' | 'center' | 'right' = 'left'
): void {
	const text = rawText.replace(/&([^&])/g, '$1').replace(/&&/g, '&').trim();
	if (!text || clipW <= 2 || clipH <= 2) return;
	const charW = 6;
	const charH = 7;
	const maxChars = Math.max(1, Math.floor((clipW - 4) / charW));
	const shown = text.length > maxChars ? text.slice(0, maxChars) : text;
	const textW = shown.length * charW - 1;
	let startX = clipX + 3;
	if (align === 'center') startX = clipX + Math.max(2, Math.floor((clipW - textW) / 2));
	else if (align === 'right') startX = clipX + Math.max(2, clipW - textW - 4);
	const startY = clipY + Math.max(1, Math.floor((clipH - charH) / 2));
	const [r, g, b] = rgb;
	const xMin = Math.max(0, clipX);
	const yMin = Math.max(0, clipY);
	const xMax = Math.min(pw, clipX + clipW);
	const yMax = Math.min(ph, clipY + clipH);

	for (let i = 0; i < shown.length; i++) {
		const ch = shown[i]!.toUpperCase();
		const glyph = CTRL_FONT_5X7[ch];
		if (!glyph) continue;
		const gx = startX + i * charW;
		for (let row = 0; row < 7; row++) {
			const bits = glyph[row]!;
			if (bits === 0) continue;
			const py = startY + row;
			if (py < yMin || py >= yMax) continue;
			for (let col = 0; col < 5; col++) {
				if ((bits & (16 >> col)) === 0) continue;
				const px = gx + col;
				if (px < xMin || px >= xMax) continue;
				const off = (py * pw + px) * 4;
				out[off] = r;
				out[off + 1] = g;
				out[off + 2] = b;
				out[off + 3] = 255;
			}
		}
	}
}

function rasterizeStandardWin32Control(
	out: Uint8Array,
	pw: number,
	ph: number,
	node: Win32TreeCompositeNode,
	x: number,
	y: number,
	w: number,
	h: number,
	pal: EraCompositePalette
): boolean {
	const cls = (node.className ?? '').trim().toLowerCase();
	if (!cls || w <= 0 || h <= 0) return false;
	const style = node.style ?? 0;
	const text = node.text ?? '';
	const fg = node.enabled === false ? pal.grayText : pal.btnText;

	if (cls === 'button') {
		const bsType = style & 0x0f;
		if (bsType === 0x07 /* BS_GROUPBOX */) {
			drawBevelRgba(out, pw, ph, x, y + 5, w, Math.max(2, h - 5), true, pal);
			if (text) {
				const labelW = Math.min(w - 16, text.length * 6 + 6);
				fillRectRgba(out, pw, ph, x + 8, y, labelW, 11, pal.face);
				drawCtrlTextRgba(out, pw, ph, text, x + 8, y, labelW, 11, fg, 'left');
			}
			return true;
		}
		if (bsType === 0x02 || bsType === 0x03 || bsType === 0x04 || bsType === 0x09) {
			// Checkbox / radio button
			const boxY = y + Math.max(0, Math.floor((h - 12) / 2));
			fillRectRgba(out, pw, ph, x + 1, boxY, 12, 12, pal.window);
			drawBevelRgba(out, pw, ph, x + 1, boxY, 12, 12, true, pal);
			drawCtrlTextRgba(out, pw, ph, text, x + 16, y, Math.max(0, w - 16), h, fg, 'left');
			return true;
		}
		fillRectRgba(out, pw, ph, x, y, w, h, pal.face);
		drawBevelRgba(out, pw, ph, x, y, w, h, false, pal);
		drawCtrlTextRgba(out, pw, ph, text, x + 2, y + 2, Math.max(0, w - 4), Math.max(0, h - 4), fg, 'center');
		return true;
	}

	if (cls === 'edit' || cls === 'richedit' || cls === 'richedit20w' || cls === 'richedit20a') {
		fillRectRgba(out, pw, ph, x, y, w, h, pal.window);
		drawBevelRgba(out, pw, ph, x, y, w, h, true, pal);
		const align = (style & 0x0002 /* ES_RIGHT */) !== 0 ? 'right' : (style & 0x0001 /* ES_CENTER */) !== 0 ? 'center' : 'left';
		drawCtrlTextRgba(out, pw, ph, text, x + 2, y + 2, Math.max(0, w - 4), Math.max(0, h - 4), pal.windowText, align);
		return true;
	}

	if (cls === 'static') {
		const ssType = style & 0x1f;
		if (ssType === 0x10 || ssType === 0x11 || ssType === 0x12) {
			drawBevelRgba(out, pw, ph, x, y, w, h, true, pal);
			return true;
		}
		if (text) {
			const align = ssType === 0x01 ? 'center' : ssType === 0x02 ? 'right' : 'left';
			drawCtrlTextRgba(out, pw, ph, text, x, y, w, h, fg, align);
		}
		return true;
	}

	if (cls === 'combobox') {
		const boxH = Math.min(h, 22);
		fillRectRgba(out, pw, ph, x, y, w, boxH, pal.window);
		drawBevelRgba(out, pw, ph, x, y, w, boxH, true, pal);
		const btnW = Math.min(16, Math.max(8, w - 4));
		fillRectRgba(out, pw, ph, x + w - btnW - 2, y + 2, btnW, Math.max(2, boxH - 4), pal.face);
		drawBevelRgba(out, pw, ph, x + w - btnW - 2, y + 2, btnW, Math.max(2, boxH - 4), false, pal);
		const selText = text || (node.listItems && node.selectedIndex !== undefined ? node.listItems[node.selectedIndex] ?? '' : '');
		drawCtrlTextRgba(out, pw, ph, selText, x + 2, y + 2, Math.max(0, w - btnW - 6), Math.max(0, boxH - 4), pal.windowText, 'left');
		return true;
	}

	if (cls === 'listbox') {
		fillRectRgba(out, pw, ph, x, y, w, h, pal.window);
		drawBevelRgba(out, pw, ph, x, y, w, h, true, pal);
		const items = node.listItems ?? [];
		const rowH = 14;
		for (let i = 0; i < items.length && (i + 1) * rowH < h - 4; i++) {
			const ry = y + 2 + i * rowH;
			const selected = i === node.selectedIndex;
			if (selected) fillRectRgba(out, pw, ph, x + 2, ry, Math.max(0, w - 4), rowH, pal.accent);
			drawCtrlTextRgba(out, pw, ph, items[i]!, x + 3, ry, Math.max(0, w - 6), rowH, selected ? pal.accentText : pal.windowText, 'left');
		}
		return true;
	}

	if (cls === 'systabcontrol32') {
		const tabH = 20;
		const items = node.tabs?.items ?? [];
		const sel = node.tabs?.selectedIndex ?? 0;
		fillRectRgba(out, pw, ph, x, y + tabH, w, Math.max(0, h - tabH), pal.face);
		drawBevelRgba(out, pw, ph, x, y + tabH, w, Math.max(0, h - tabH), false, pal);
		let tx = x + 2;
		for (let i = 0; i < items.length && tx < x + w - 8; i++) {
			const label = items[i] ?? '';
			const tw = Math.min(x + w - tx - 2, Math.max(44, label.length * 6 + 14));
			const ty = i === sel ? y : y + 2;
			const th = i === sel ? tabH + 1 : tabH - 2;
			fillRectRgba(out, pw, ph, tx, ty, tw, th, pal.face);
			drawBevelRgba(out, pw, ph, tx, ty, tw, th, false, pal);
			drawCtrlTextRgba(out, pw, ph, label, tx + 2, ty + 2, tw - 4, th - 4, fg, 'center');
			tx += tw + 1;
		}
		return true;
	}

	if (cls === 'msctls_trackbar32') {
		fillRectRgba(out, pw, ph, x, y, w, h, pal.face);
		const vert = (style & 0x0002 /* TBS_VERT */) !== 0 || h > w * 1.5;
		const min = node.trackbar?.min ?? 0;
		const max = node.trackbar?.max ?? 100;
		const pos = node.trackbar?.pos ?? min;
		const ratio = max > min ? Math.max(0, Math.min(1, (pos - min) / (max - min))) : 0;
		if (vert) {
			const gx = x + Math.floor(w / 2) - 2;
			drawBevelRgba(out, pw, ph, gx, y + 6, 4, Math.max(4, h - 12), true, pal);
			const thumbY = y + 6 + Math.round(ratio * Math.max(0, h - 22));
			fillRectRgba(out, pw, ph, x + Math.max(2, Math.floor(w / 2) - 9), thumbY, Math.min(18, Math.max(6, w - 4)), 10, pal.face);
			drawBevelRgba(out, pw, ph, x + Math.max(2, Math.floor(w / 2) - 9), thumbY, Math.min(18, Math.max(6, w - 4)), 10, false, pal);
		} else {
			const gy = y + Math.floor(h / 2) - 2;
			drawBevelRgba(out, pw, ph, x + 6, gy, Math.max(4, w - 12), 4, true, pal);
			const thumbX = x + 6 + Math.round(ratio * Math.max(0, w - 22));
			fillRectRgba(out, pw, ph, thumbX, y + Math.max(2, Math.floor(h / 2) - 9), 10, Math.min(18, Math.max(6, h - 4)), pal.face);
			drawBevelRgba(out, pw, ph, thumbX, y + Math.max(2, Math.floor(h / 2) - 9), 10, Math.min(18, Math.max(6, h - 4)), false, pal);
		}
		return true;
	}

	if (cls === 'syslistview32') {
		fillRectRgba(out, pw, ph, x, y, w, h, pal.window);
		drawBevelRgba(out, pw, ph, x, y, w, h, true, pal);
		const cols = node.listView?.columns ?? [];
		const headerH = cols.length > 0 ? 18 : 0;
		let colX = x + 2;
		for (const col of cols) {
			const cw = Math.min(x + w - 2 - colX, Math.max(24, col.width || 80));
			if (cw <= 0) break;
			fillRectRgba(out, pw, ph, colX, y + 2, cw, headerH, pal.face);
			drawBevelRgba(out, pw, ph, colX, y + 2, cw, headerH, false, pal);
			drawCtrlTextRgba(out, pw, ph, col.text, colX + 2, y + 2, cw - 4, headerH, fg, 'left');
			colX += cw;
		}
		const rows = node.listView?.rows ?? [];
		const selIdx = node.listView?.selectedIndex ?? -1;
		const rowH = 15;
		for (let r = 0; r < rows.length && headerH + 2 + (r + 1) * rowH <= h - 2; r++) {
			const ry = y + 2 + headerH + r * rowH;
			const isSel = r === selIdx;
			if (isSel) fillRectRgba(out, pw, ph, x + 2, ry, Math.max(0, w - 4), rowH, pal.accent);
			let rx = x + 2;
			const row = rows[r]!;
			for (let c = 0; c < Math.max(1, cols.length); c++) {
				const cw = cols[c] ? Math.max(24, cols[c]!.width || 80) : Math.max(0, w - 4);
				const avail = Math.min(cw, x + w - 2 - rx);
				if (avail <= 0) break;
				drawCtrlTextRgba(out, pw, ph, row[c] ?? '', rx + 2, ry, avail - 4, rowH, isSel ? pal.accentText : pal.windowText, 'left');
				rx += cw;
			}
		}
		return true;
	}

	if (cls === 'systreeview32') {
		fillRectRgba(out, pw, ph, x, y, w, h, pal.window);
		drawBevelRgba(out, pw, ph, x, y, w, h, true, pal);
		const nodes = node.treeView?.nodes ?? [];
		const rowH = 15;
		for (let i = 0; i < nodes.length && (i + 1) * rowH <= h - 4; i++) {
			const tn = nodes[i]!;
			const indent = 6 + (tn.depth ?? 0) * 14;
			drawCtrlTextRgba(out, pw, ph, tn.text, x + indent, y + 2 + i * rowH, Math.max(0, w - indent - 4), rowH, pal.windowText, 'left');
		}
		return true;
	}

	if (cls === 'msctls_statusbar32') {
		fillRectRgba(out, pw, ph, x, y, w, h, pal.face);
		const parts = node.statusParts ?? (text ? [text] : []);
		const count = Math.max(1, parts.length);
		const widths = node.statusPartWidths;
		for (let i = 0; i < count; i++) {
			const left = i === 0 ? 0 : (widths && widths[i - 1]! >= 0 ? widths[i - 1]! : Math.floor((w * i) / count));
			const right = widths && i < widths.length
				? (widths[i]! < 0 ? w : Math.min(w, widths[i]!))
				: (i === count - 1 ? w : Math.floor((w * (i + 1)) / count));
			const pwPane = Math.max(0, right - left - 2);
			if (pwPane > 2) {
				drawBevelRgba(out, pw, ph, x + left + 1, y + 2, pwPane, Math.max(2, h - 4), true, pal);
				drawCtrlTextRgba(out, pw, ph, parts[i] ?? '', x + left + 3, y + 2, pwPane - 4, Math.max(0, h - 4), fg, 'left');
			}
		}
		return true;
	}

	return false;
}

/**
 * Composites a Win32 primary top-level HWND framebuffer together with all visible
 * descendant child HWNDs (toolbars, Edit controls, buttons, wxWidgets panels,
 * status bars) at their exact tree-relative `(x, y)` coordinates so multi-HWND
 * Win32 apps like Audacity, Notepad, Calc, and Explorer render pixel-identically
 * without any child control ever overwriting or stretching the primary window.
 */
export function compositeWin32TreeFrame(
	primaryHwnd: number,
	rootNodes: readonly Win32TreeCompositeNode[],
	hwndFrames: ReadonlyMap<number, Win32HwndFramebuffer>,
	edition?: string
): Win32HwndFramebuffer | null {
	const primaryFrame = hwndFrames.get(primaryHwnd);
	if (!primaryFrame || primaryFrame.width <= 0 || primaryFrame.height <= 0) {
		return null;
	}
	const pw = primaryFrame.width;
	const ph = primaryFrame.height;
	const findNode = (nodes: readonly Win32TreeCompositeNode[]): Win32TreeCompositeNode | null => {
		for (const n of nodes) {
			if (n.hwnd === primaryHwnd) return n;
			if (n.children && n.children.length > 0) {
				const hit = findNode(n.children);
				if (hit) return hit;
			}
		}
		return null;
	};
	const primaryNode = findNode(rootNodes);
	if (!primaryNode || !primaryNode.children || primaryNode.children.length === 0) {
		return primaryFrame;
	}

	const pal = getEraCompositePalette(edition);
	const out = new Uint8Array(primaryFrame.rgba.subarray(0, pw * ph * 4));
	const blitChild = (node: Win32TreeCompositeNode, ox: number, oy: number): void => {
		if (node.visible === false) return;
		const cx = ox + Math.round(node.x ?? node.rect?.left ?? 0);
		const cy = oy + Math.round(node.y ?? node.rect?.top ?? 0);
		const cwNode = Math.round(node.width ?? (node.rect ? node.rect.right - node.rect.left : 0));
		const chNode = Math.round(node.height ?? (node.rect ? node.rect.bottom - node.rect.top : 0));
		const frame = hwndFrames.get(node.hwnd);
		if (frame && frame.width > 0 && frame.height > 0 && frame.rgba.byteLength >= frame.width * frame.height * 4) {
			const cw = frame.width;
			const ch = frame.height;
			const startX = Math.max(0, cx);
			const startY = Math.max(0, cy);
			const endX = Math.min(pw, cx + cw);
			const endY = Math.min(ph, cy + ch);
			if (startX < endX && startY < endY) {
				const src = frame.rgba;
				for (let dy = startY; dy < endY; dy++) {
					const sy = dy - cy;
					let dOff = (dy * pw + startX) * 4;
					let sOff = (sy * cw + (startX - cx)) * 4;
					for (let dx = startX; dx < endX; dx++) {
						const sa = src[sOff + 3]!;
						if (sa === 255) {
							out[dOff] = src[sOff]!;
							out[dOff + 1] = src[sOff + 1]!;
							out[dOff + 2] = src[sOff + 2]!;
							out[dOff + 3] = 255;
						} else if (sa > 0) {
							const inv = 255 - sa;
							out[dOff] = ((src[sOff]! * sa + out[dOff]! * inv) / 255) | 0;
							out[dOff + 1] = ((src[sOff + 1]! * sa + out[dOff + 1]! * inv) / 255) | 0;
							out[dOff + 2] = ((src[sOff + 2]! * sa + out[dOff + 2]! * inv) / 255) | 0;
							out[dOff + 3] = 255;
						}
						dOff += 4;
						sOff += 4;
					}
				}
			}
		} else if (cwNode > 0 && chNode > 0) {
			rasterizeStandardWin32Control(out, pw, ph, node, cx, cy, cwNode, chNode, pal);
		}
		if (node.children && node.children.length > 0) {
			for (const child of node.children) {
				blitChild(child, cx, cy);
			}
		}
	};

	for (const child of primaryNode.children) {
		blitChild(child, 0, 0);
	}
	return { width: pw, height: ph, rgba: out };
}

export function prepareWin32CoExecLaunchArgs(
	exeName: string,
	commandLine: string,
	args?: readonly string[]
): { commandLine: string; args: string[] | undefined } {
	const base = exeName.trim().toLowerCase().replace(/^.*[/\\]/, '');
	const argList = args && args.length > 0 ? [...args] : undefined;
	if (base === 'explorer.exe') {
		const hasExplicitTarget =
			(argList !== undefined && argList.length > 0) ||
			/\s+(?:\/e|\/root|\/select|\/shell|[a-z]:\\)/i.test(commandLine);
		if (!hasExplicitTarget) {
			return {
				commandLine: `${commandLine} /e,C:\\`,
				args: ['/e,C:\\'],
			};
		}
	}
	return { commandLine, args: argList };
}

let nextCoExecPid = 4100;

async function spawnDefaultWin32WorkerBackend(
	req: CoExecBackendSpawnRequest,
	openBundleFn: (bundleKey: string) => Promise<boolean>,
	hostCallbacks?: {
		onShellExecute?: (command: string) => boolean;
		listProcesses?: () => Array<{ pid: number; name: string }>;
	}
): Promise<CoExecBackendHandle | null> {
	const [appBundlesMod, workerMod] = await Promise.all([
		import('../../nt/appBundles'),
		import('../win32SessionWorker'),
	]);
	if (!workerMod.win32SessionWorkersEnabled()) {
		return null;
	}

	const isStaticDoom = req.resolved.bundleKey === 'static-win32:doom.exe';
	const isStaticRobloxStudio = req.resolved.bundleKey === 'static-win32:roblox-studio';
	const isStaticRobloxPlayer = req.resolved.bundleKey === 'static-win32:roblox-player';
	const isStaticBundle = isStaticDoom || isStaticRobloxStudio || isStaticRobloxPlayer;
	if (!isStaticBundle) {
		const opened = await openBundleFn(req.resolved.bundleKey);
		if (!opened) return null;
	}

	const [{ MemoryNtFs }, { NtRegistry }] = await Promise.all([
		import('../../nt/ntdll/syscalls'),
		import('../../nt/registry'),
	]);
	const memFs = new MemoryNtFs();
	const registry = new NtRegistry();

	const files: Record<string, ArrayBuffer> = {};
	let exeName = req.resolved.exeName;
	let cwd = 'C:\\';
	let commandLine = req.event.commandLine ?? exeName;
	let overrideArgs: string[] | undefined = req.event.args;

	if (isStaticRobloxStudio || isStaticRobloxPlayer) {
		const exeUrl = isStaticRobloxStudio
			? '/roblox-studio/RobloxStudioBeta.exe'
			: '/roblox-player/RobloxPlayerBeta.exe';
		const dirName = isStaticRobloxStudio ? 'RobloxStudio' : 'RobloxPlayer';
		const exeResp = await fetch(exeUrl);
		if (!exeResp.ok) {
			req.onError(`Missing staged binary: ${exeUrl} (HTTP ${exeResp.status})`);
			return null;
		}
		const exeBytes = new Uint8Array(await exeResp.arrayBuffer());
		exeName = isStaticRobloxStudio ? 'RobloxStudioBeta.exe' : 'RobloxPlayerBeta.exe';
		files[exeName] = exeBytes.slice().buffer;
		await memFs.mkdir(`/${dirName}`, { recursive: true });
		await memFs.writeFileBytes(`/${dirName}/${exeName}`, exeBytes);
		cwd = `C:\\${dirName}`;
		overrideArgs =
			overrideArgs && overrideArgs.length > 0
				? overrideArgs
				: isStaticRobloxStudio
					? ['-baseUrl', 'https://roblox.int.eli.gift']
					: undefined;
		commandLine =
			req.event.commandLine ??
			(isStaticRobloxStudio
				? `C:\\${dirName}\\${exeName} -baseUrl https://roblox.int.eli.gift`
				: `C:\\${dirName}\\${exeName}`);
	} else if (isStaticDoom) {
		const [exeResp, wadResp] = await Promise.all([
			fetch('/win32-games/doom/doom.exe'),
			fetch('/win32-games/doom/freedoom1.wad.gz'),
		]);
		if (!exeResp.ok || !wadResp.ok) return null;
		const exeBytes = new Uint8Array(await exeResp.arrayBuffer());
		let wadBytes = new Uint8Array(await wadResp.arrayBuffer());
		if (
			wadBytes.length >= 2 &&
			wadBytes[0] === 0x1f &&
			wadBytes[1] === 0x8b &&
			typeof DecompressionStream !== 'undefined'
		) {
			const ds = new DecompressionStream('gzip');
			const stream = new Blob([wadBytes]).stream().pipeThrough(ds);
			wadBytes = new Uint8Array(await new Response(stream).arrayBuffer());
		}
		exeName = 'doom.exe';
		files[exeName] = exeBytes.slice().buffer;
		files['freedoom1.wad'] = wadBytes.slice().buffer;
		await memFs.mkdir('/doom', { recursive: true });
		await memFs.writeFileBytes('/doom/doom.exe', exeBytes);
		await memFs.writeFileBytes('/doom/freedoom1.wad', wadBytes);
		cwd = 'C:\\doom';
		overrideArgs = overrideArgs && overrideArgs.length > 0 ? overrideArgs : ['-iwad', 'C:\\doom\\freedoom1.wad'];
		commandLine = req.event.commandLine ?? 'C:\\doom\\doom.exe -iwad C:\\doom\\freedoom1.wad';
	} else if (req.resolved.isVapp) {
		const { installPortableAppPackage } = await import('../../nt/appPackageManager');
		const versionId = req.resolved.bundleKey.includes('@')
			? req.resolved.bundleKey.slice(req.resolved.bundleKey.indexOf('@') + 1)
			: undefined;
		const result = await installPortableAppPackage(req.resolved.stem, req.resolved.targetEdition, memFs, registry, {
			versionId,
			fetchImpl: (url, init) => appBundlesMod.fetchWithAppBundle(String(url), init),
		});
		const epParts = result.entrypointVfsPath.split('/');
		exeName = epParts[epParts.length - 1] || exeName;
		const epDir = epParts.slice(0, -1).join('/') || '/';
		await collectDirFiles(memFs, epDir, files);
		if (!files[exeName]) {
			const epBytes = await memFs.readFileBytes(result.entrypointVfsPath);
			files[exeName] = epBytes.slice().buffer;
		}
		cwd = result.installDirWinPath || 'C:\\';
		commandLine = req.event.commandLine ?? result.entrypointWinPath ?? exeName;
	} else {
		const searchEditions = buildEditionFallbackList(req.resolved.targetEdition);
		let bin = null;
		for (const ed of searchEditions) {
			bin = await appBundlesMod.waitBundledCatalogBinary(ed, exeName, 'x86');
			if (bin) break;
		}
		if (!bin) return null;
		files[exeName] = bin.bytes.slice().buffer;
		cwd = 'C:\\WINDOWS\\system32';
		commandLine = req.event.commandLine ?? `C:\\WINDOWS\\system32\\${exeName}`;
	}

	const mainBuf = files[exeName];
	if (!mainBuf) return null;

	const localFilesByLower = new Map<string, Uint8Array>();
	for (const [name, buf] of Object.entries(files)) {
		// Copy before Win32SessionWorker transfers (detaches) init.files ArrayBuffers.
		localFilesByLower.set(name.toLowerCase(), new Uint8Array(buf.slice(0)));
	}

	let primaryHwnd = 0;
	let lastButtons = 0;
	let disposed = false;
	let latestTreeNodes: Win32TreeCompositeNode[] = [];
	const hwndFrames = new Map<number, Win32HwndFramebuffer>();

	const visualEdition = req.guestEdition ?? req.event.edition ?? req.resolved.targetEdition;
	const launchSpec = prepareWin32CoExecLaunchArgs(exeName, commandLine, overrideArgs);

	const emitCompositedPrimary = (): void => {
		if (primaryHwnd === 0) return;
		const composited = compositeWin32TreeFrame(primaryHwnd, latestTreeNodes, hwndFrames, visualEdition);
		if (composited) {
			req.onFrame(composited.rgba, composited.width, composited.height);
		}
	};

	const worker: Win32SessionWorker = new workerMod.Win32SessionWorker(
		{
			compatProfile: compatProfileForEdition(visualEdition),
			hives: [],
			exeName,
			files,
			commandLine: launchSpec.commandLine,
			args: launchSpec.args,
			cwd,
			pid: nextCoExecPid++,
			resolvesDlls: true,
			maxWallMs: 12,
		},
		{
			fs: { kernel: memFs, vibe: memFs },
			fileDialog: async () => null,
			fontDialog: async () => null,
			colorDialog: async () => null,
			shellExecute: (shellReq: unknown) => {
				if (!hostCallbacks?.onShellExecute) return false;
				const rec = shellReq && typeof shellReq === 'object' ? (shellReq as Record<string, unknown>) : null;
				const file = typeof rec?.file === 'string' ? rec.file.trim() : typeof shellReq === 'string' ? shellReq.trim() : '';
				return file ? hostCallbacks.onShellExecute(file) : false;
			},
			runDialog: async () => null,
			browseFolder: async () => null,
			resolveDll: async (name: string) => {
				const lower = name.trim().toLowerCase();
				const localHit = localFilesByLower.get(lower);
				if (localHit) return localHit;
				for (const ed of buildEditionFallbackList(req.resolved.targetEdition)) {
					const hit = await appBundlesMod.waitBundledCatalogBinary(ed, name, 'x86');
					if (hit) return hit.bytes;
				}
				const companion = await appBundlesMod.waitBundledCompanionDll(name);
				if (companion) return companion;
				return null;
			},
			fetch: (url, init) => appBundlesMod.fetchWithAppBundle(url, init),
			listProcesses: () =>
				(hostCallbacks?.listProcesses?.() ?? []).map((p) => ({
					pid: p.pid,
					parentPid: 4,
					sessionId: 1,
					imageName: p.name,
					windowTitle: p.name,
					workingSetBytes: 4 * 1024 * 1024,
					cpuMs: 10,
					startedAt: Date.now(),
					handleCount: 32,
					threadCount: 1,
					basePriority: 8,
				})),
			terminateProcess: () => {},
		},
		(msg: HleSessionToPage) => {
			if (disposed) return;
			switch (msg.type) {
				case 'window-tree': {
					const tree = msg.tree as {
						primaryHwnd?: number;
						windows?: Win32TreeCompositeNode[];
					};
					if (Array.isArray(tree.windows)) {
						latestTreeNodes = tree.windows;
					}
					if (latestTreeNodes.length > 0) {
						const nonShellVisible = latestTreeNodes.find((w) => {
							const cls = (w.className ?? '').toLowerCase();
							return w.visible !== false && cls !== 'shell_traywnd' && cls !== 'progman';
						});
						if (nonShellVisible && nonShellVisible.hwnd > 0) {
							primaryHwnd = nonShellVisible.hwnd;
						} else if (typeof tree.primaryHwnd === 'number' && tree.primaryHwnd > 0) {
							primaryHwnd = tree.primaryHwnd;
						} else {
							const firstVisible =
								latestTreeNodes.find((w) => w.visible !== false) ?? latestTreeNodes[0];
							if (firstVisible && firstVisible.hwnd > 0) {
								primaryHwnd = firstVisible.hwnd;
							}
						}
					} else if (typeof tree.primaryHwnd === 'number' && tree.primaryHwnd > 0) {
						primaryHwnd = tree.primaryHwnd;
					}
					emitCompositedPrimary();
					return;
				}
				case 'framebuffer': {
					if (primaryHwnd === 0 && msg.hwnd > 0) {
						primaryHwnd = msg.hwnd;
					}
					if (msg.width > 0 && msg.height > 0 && msg.rgba.byteLength >= msg.width * msg.height * 4) {
						hwndFrames.set(msg.hwnd, {
							width: msg.width,
							height: msg.height,
							rgba: new Uint8Array(msg.rgba),
						});
						emitCompositedPrimary();
					}
					return;
				}
				case 'guest-exit':
					req.onExit(msg.exitCode);
					return;
				case 'loop-exit':
					req.onExit(msg.result.exitCode);
					return;
				case 'error':
					req.onError(msg.message);
					return;
				default:
					return;
			}
		}
	);

	if (req.event.width && req.event.height) {
		void worker.resizePrimaryWindow(req.event.width, req.event.height);
	}

	return {
		sendPointer(ev: CoExecPointerEvent): void {
			if (disposed) return;
			const buttons = typeof ev.buttons === 'number' ? ev.buttons : lastButtons;
			lastButtons = buttons;
			if (ev.kind === 'dblclick') {
				worker.post({ type: 'mouse-event', hwnd: primaryHwnd, kind: 'ldown', x: ev.x, y: ev.y, buttons: 1 });
				worker.post({ type: 'mouse-event', hwnd: primaryHwnd, kind: 'lup', x: ev.x, y: ev.y, buttons: 0 });
				return;
			}
			const kind = pointerEventToMouseKind(ev);
			worker.post({
				type: 'mouse-event',
				hwnd: primaryHwnd,
				kind,
				x: ev.x,
				y: ev.y,
				buttons,
			});
		},
		sendKey(ev: CoExecKeyEvent): void {
			if (disposed) return;
			const keyCode = resolveWin32KeyCode(ev);
			const kind = ev.kind ?? (ev.pressed === false ? 'up' : 'down');
			if (keyCode > 0) {
				worker.post({
					type: 'key-event',
					hwnd: primaryHwnd,
					kind,
					keyCode,
					lParam: ev.lParam ?? 0,
				});
			}
			// Forward WM_CHAR for printable characters on key-down so real Win32 EDIT/dialog controls receive text.
			if (kind === 'down' && ev.char && ev.char.length > 0) {
				const chCode = ev.char.charCodeAt(0);
				if (chCode >= 0x20 || chCode === 0x08 || chCode === 0x09 || chCode === 0x0d) {
					worker.post({
						type: 'key-event',
						hwnd: primaryHwnd,
						kind: 'char',
						keyCode: chCode,
						lParam: ev.lParam ?? 0,
					});
				}
			}
		},
		resize(width: number, height: number): void {
			if (disposed || width <= 0 || height <= 0) return;
			void worker.resizePrimaryWindow(width, height);
		},
		dispose(): void {
			if (disposed) return;
			disposed = true;
			worker.stop();
		},
	};
}

export class VibeExeCoExecutor {
	enabled: boolean;
	strictParityMode: boolean;
	readonly exeReplacementDefault = true;

	private readonly defaultEdition: string;
	private readonly uiMaeThreshold: number;
	private readonly onSurface: (winId: number, rgba: Uint8Array, width: number, height: number) => void;
	private readonly onClearSurface?: (winId: number) => void;
	private readonly onError?: (winId: number, exe: string, message: string) => void;
	private readonly onShellExecute?: (command: string) => boolean;
	private readonly onBugCheck?: (bugCheck: VibeDosBugCheck) => void;
	private readonly onBugCheckPushedPast?: (bugCheck: VibeDosBugCheck) => void;
	private readonly loadBundleIndexFn: () => Promise<AppBundleIndex | null>;
	private readonly openBundleFn: (bundleKey: string) => Promise<boolean>;
	private readonly spawnBackendFn: (req: CoExecBackendSpawnRequest) => Promise<CoExecBackendHandle | null>;

	private readonly sessions = new Map<number, InternalCoExecSession>();
	private readonly bugCheckHistory: VibeDosBugCheck[] = [];
	private readonly routineDivergenceStats = new Map<string, RoutineDivergenceStat>();
	private activeBugCheck: VibeDosBugCheck | null = null;
	private bugCheckSeq = 0;
	private cachedIndexPromise: Promise<AppBundleIndex | null> | null = null;
	private disposed = false;

	constructor(options: VibeExeCoExecutorOptions) {
		this.enabled = options.enabled ?? true;
		this.strictParityMode = options.strictParityMode ?? true;
		this.uiMaeThreshold = options.uiMaeThreshold ?? 12.0;
		this.defaultEdition = normalizeEditionSlug(options.edition);
		this.onSurface = options.onSurface;
		this.onClearSurface = options.onClearSurface;
		this.onError = options.onError;
		this.onShellExecute = options.onShellExecute;
		this.onBugCheck = options.onBugCheck;
		this.onBugCheckPushedPast = options.onBugCheckPushedPast;
		this.loadBundleIndexFn =
			options.loadBundleIndex ??
			(() => import('../../nt/appBundles').then((m) => m.loadAppBundleIndex()).catch(() => null));
		this.openBundleFn =
			options.openBundle ??
			((bundleKey: string) => import('../../nt/appBundles').then((m) => m.openAppBundle(bundleKey)).catch(() => false));
		this.spawnBackendFn =
			options.spawnBackend ??
			((req: CoExecBackendSpawnRequest) =>
				spawnDefaultWin32WorkerBackend(req, this.openBundleFn, {
					onShellExecute: this.onShellExecute,
					listProcesses: () =>
						Array.from(this.sessions.values()).map((s) => ({
							pid: 4100 + s.winId,
							name: s.exe,
						})),
				}));
	}

	setEnabled(enabled: boolean): void {
		this.enabled = enabled;
		if (!enabled) {
			this.closeAllSessions();
		}
	}

	setStrictParityMode(enabled: boolean): void {
		this.strictParityMode = enabled;
	}

	getActiveBugCheck(): VibeDosBugCheck | null {
		return this.activeBugCheck;
	}

	getBugCheckHistory(): readonly VibeDosBugCheck[] {
		return this.bugCheckHistory;
	}

	getRankedDivergingRoutines(): RoutineDivergenceStat[] {
		return Array.from(this.routineDivergenceStats.values()).sort((a, b) => {
			if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
			if (b.count !== a.count) return b.count - a.count;
			return b.maxScore - a.maxScore;
		});
	}

	reportBugCheck(params: {
		winId: number;
		exeName: string;
		routineName: string;
		divergenceKind: DivergenceKind;
		divergenceScore: number;
		expectedTrace: string;
		actualTrace: string;
	}): VibeDosBugCheck {
		const session = this.sessions.get(params.winId);
		if (session) {
			session.implementationStatus = PROVISIONAL_FAKE_IMPL;
			session.divergenceCount++;
		}
		const score = Number(Math.max(0, Math.min(100, params.divergenceScore)).toFixed(2));
		const bugCheck: VibeDosBugCheck = {
			id: `vdbc-${++this.bugCheckSeq}`,
			stopCode: VIBEDOS_BUGCHECK_STOP_CODE,
			bugCheckName: VIBEDOS_BUGCHECK_NAME,
			exeName: params.exeName,
			winId: params.winId,
			routineName: params.routineName,
			divergenceKind: params.divergenceKind,
			divergenceScore: score,
			expectedTrace: params.expectedTrace,
			actualTrace: params.actualTrace,
			implementationStatus: PROVISIONAL_FAKE_IMPL,
			timestampMs: Date.now(),
			pushedPast: false,
		};

		this.bugCheckHistory.push(bugCheck);
		const statKey = `${params.exeName.toLowerCase()}!${params.routineName}`;
		const existing = this.routineDivergenceStats.get(statKey);
		if (existing) {
			existing.count++;
			existing.maxScore = Math.max(existing.maxScore, score);
			existing.totalScore = Number((existing.totalScore + score).toFixed(2));
			existing.lastExpectedTrace = params.expectedTrace;
			existing.lastActualTrace = params.actualTrace;
		} else {
			this.routineDivergenceStats.set(statKey, {
				exeName: params.exeName,
				routineName: params.routineName,
				divergenceKind: params.divergenceKind,
				count: 1,
				maxScore: score,
				totalScore: score,
				pushedPastCount: 0,
				lastExpectedTrace: params.expectedTrace,
				lastActualTrace: params.actualTrace,
			});
		}

		if (this.strictParityMode) {
			this.activeBugCheck = bugCheck;
			this.onBugCheck?.(bugCheck);
		}
		return bugCheck;
	}

	pushPastBugCheck(bugCheckId?: string): VibeDosBugCheck | null {
		const target =
			bugCheckId
				? this.bugCheckHistory.find((b) => b.id === bugCheckId && !b.pushedPast) ?? null
				: this.activeBugCheck;
		if (!target) return null;
		target.pushedPast = true;
		const statKey = `${target.exeName.toLowerCase()}!${target.routineName}`;
		const stat = this.routineDivergenceStats.get(statKey);
		if (stat) {
			stat.pushedPastCount++;
		}
		if (this.activeBugCheck?.id === target.id) {
			// Advance to any remaining un-dismissed bugcheck or clear the active BSOD overlay.
			const nextPending = this.bugCheckHistory.find((b) => !b.pushedPast) ?? null;
			this.activeBugCheck = nextPending;
		}
		this.onBugCheckPushedPast?.(target);
		return target;
	}

	checkUiSurfaceParity(
		winId: number,
		realSurface: ParityUiSurfaceSample,
		fakeSurface: ParityUiSurfaceSample,
		exeNameOverride?: string
	): VibeDosBugCheck | null {
		if (!this.strictParityMode) return null;
		const session = this.sessions.get(winId);
		const exeName = exeNameOverride ?? session?.exe ?? 'unknown.exe';
		const routineName = realSurface.routineName ?? fakeSurface.routineName ?? 'Gdi32::PresentSurface';
		const dw = Math.abs(realSurface.width - fakeSurface.width);
		const dh = Math.abs(realSurface.height - fakeSurface.height);
		const diff = computeSurfaceDivergenceMae(
			realSurface.rgba,
			realSurface.width,
			realSurface.height,
			fakeSurface.rgba,
			fakeSurface.width,
			fakeSurface.height
		);
		if (dw > 2 || dh > 2) {
			const geomScore = Math.min(100, 35 + Math.round((dw + dh) * 0.5));
			return this.reportBugCheck({
				winId,
				exeName,
				routineName,
				divergenceKind: 'ui',
				divergenceScore: geomScore,
				expectedTrace: `real_surface=${realSurface.width}x${realSurface.height} mae=${diff.mae}`,
				actualTrace: `fake_surface=${fakeSurface.width}x${fakeSurface.height} dw=${dw} dh=${dh}`,
			});
		}
		if (diff.comparedPixels > 0 && diff.mae > this.uiMaeThreshold) {
			const visualScore = Math.min(100, Number(((diff.mae / 255) * 100 + diff.changedPixelRatio * 40).toFixed(2)));
			return this.reportBugCheck({
				winId,
				exeName,
				routineName,
				divergenceKind: 'ui',
				divergenceScore: visualScore,
				expectedTrace: `real_surface=${realSurface.width}x${realSurface.height} threshold_mae<=${this.uiMaeThreshold}`,
				actualTrace: `fake_surface=${fakeSurface.width}x${fakeSurface.height} mae=${diff.mae} changed=${(diff.changedPixelRatio * 100).toFixed(1)}%`,
			});
		}
		return null;
	}

	checkApiSequenceParity(winId: number, exeName: string, sample: ParityApiTraceSample): VibeDosBugCheck | null {
		if (!this.strictParityMode) return null;
		const maxLen = Math.max(sample.expectedCalls.length, sample.actualCalls.length);
		if (maxLen === 0) return null;
		let mismatches = 0;
		let firstMismatchIdx = -1;
		for (let i = 0; i < maxLen; i++) {
			if (sample.expectedCalls[i] !== sample.actualCalls[i]) {
				mismatches++;
				if (firstMismatchIdx < 0) firstMismatchIdx = i;
			}
		}
		if (mismatches === 0) return null;
		const score = Math.min(100, Math.max(15, Number(((mismatches / maxLen) * 100).toFixed(2))));
		return this.reportBugCheck({
			winId,
			exeName,
			routineName: sample.routineName,
			divergenceKind: 'api',
			divergenceScore: score,
			expectedTrace: `seq[${firstMismatchIdx}]=${sample.expectedCalls[firstMismatchIdx] ?? '<eof>'} (${sample.expectedCalls.join(' -> ')})`,
			actualTrace: `seq[${firstMismatchIdx}]=${sample.actualCalls[firstMismatchIdx] ?? '<eof>'} (${sample.actualCalls.join(' -> ')})`,
		});
	}

	checkStateParity(winId: number, exeName: string, sample: ParityStateSample): VibeDosBugCheck | null {
		if (!this.strictParityMode) return null;
		if (sample.expectedState.trim() === sample.actualState.trim()) return null;
		return this.reportBugCheck({
			winId,
			exeName,
			routineName: sample.routineName,
			divergenceKind: 'state',
			divergenceScore: sample.divergenceScore ?? 55,
			expectedTrace: sample.expectedState,
			actualTrace: sample.actualState,
		});
	}

	getActiveSessions(): ReadonlyMap<number, CoExecExeSession> {
		return this.sessions;
	}

	getSession(winId: number): CoExecExeSession | undefined {
		return this.sessions.get(winId);
	}

	pollAndProcess(eventsJson: string | null | undefined): number {
		if (this.disposed || !this.enabled) return 0;
		const events = parseCoExecEventsJson(eventsJson);
		let processed = 0;
		for (const ev of events) {
			if (this.handleEvent(ev)) {
				processed++;
			}
		}
		return processed;
	}

	handleEvent(ev: CoExecEvent): boolean {
		if (this.disposed) return false;
		if (!this.enabled && ev.type !== 'close') return false;

		switch (ev.type) {
			case 'open':
				this.handleOpen(ev);
				return true;
			case 'pointer':
				return this.handlePointer(ev);
			case 'key':
				return this.handleKey(ev);
			case 'resize':
				return this.handleResize(ev);
			case 'close':
				return this.handleClose(ev);
			default:
				return false;
		}
	}

	private getBundleIndex(): Promise<AppBundleIndex | null> {
		if (!this.cachedIndexPromise) {
			this.cachedIndexPromise = this.loadBundleIndexFn().catch(() => null);
		}
		return this.cachedIndexPromise;
	}

	private handleOpen(ev: CoExecOpenEvent): void {
		// Replace any stale session sharing the same winId.
		if (this.sessions.has(ev.winId)) {
			this.closeSession(ev.winId);
		}

		// Keep zero-emulation compiled WASM apps (and dwm.exe) on native WASM without
		// booting an x86 Win32SessionWorker unless vibebox.forceX86Emulation === '1'.
		if (isRustPortPrimaryExe(ev.exe) || resolveXpAppRoute(ev.exe).mode === 'wasm') {
			return;
		}

		const edition = normalizeEditionSlug(ev.edition ?? this.defaultEdition);
		const session: InternalCoExecSession = {
			winId: ev.winId,
			exe: ev.exe,
			edition,
			requestedBundleId: ev.bundleId,
			implementationStatus: PROVISIONAL_FAKE_IMPL,
			bundleKey: null,
			status: 'resolving',
			width: ev.width ?? 640,
			height: ev.height ?? 480,
			framesReceived: 0,
			divergenceCount: 0,
			lastError: null,
			disposed: false,
			backend: null,
			pendingInputs: [],
			bootPromise: null,
		};
		this.sessions.set(ev.winId, session);

		session.bootPromise = this.bootSession(session, ev);
	}

	private async bootSession(session: InternalCoExecSession, ev: CoExecOpenEvent): Promise<void> {
		try {
			const index = await this.getBundleIndex();
			if (this.disposed || session.disposed || this.sessions.get(session.winId) !== session) return;

			const resolved = resolveExeBundle(ev.exe, ev.bundleId, session.edition, index);
			if (!resolved) {
				session.status = 'fallback';
				session.pendingInputs.length = 0;
				return;
			}

			session.bundleKey = resolved.bundleKey;
			session.status = 'booting';

			const backend = await this.spawnBackendFn({
				winId: session.winId,
				resolved,
				event: { ...ev, edition: session.edition },
				guestEdition: session.edition,
				onFrame: (rgba, width, height) => {
					if (this.disposed || session.disposed || this.sessions.get(session.winId) !== session) return;
					const normalized = normalizeExeFrameRgba(rgba, width, height);
					if (!normalized) return;
					session.width = width;
					session.height = height;
					session.framesReceived++;
					session.status = 'running';
					this.onSurface(session.winId, normalized, width, height);
				},
				onExit: () => {
					if (session.disposed) return;
					this.closeSession(session.winId);
				},
				onError: (message) => {
					if (session.disposed) return;
					session.status = 'error';
					session.lastError = message;
					this.onError?.(session.winId, session.exe, message);
					if (this.strictParityMode) {
						const routineMatch = /([A-Za-z0-9_]+(?:![A-Za-z0-9_]+|::[A-Za-z0-9_]+))/.exec(message);
						this.reportBugCheck({
							winId: session.winId,
							exeName: session.exe,
							routineName: routineMatch ? routineMatch[1]! : 'Win32::UnhandledRoutine',
							divergenceKind: 'api',
							divergenceScore: 85,
							expectedTrace: `real_exe(${session.exe}) clean Win32 execution`,
							actualTrace: `unhandled_error: ${message}`,
						});
					}
				},
			});

			if (this.disposed || session.disposed || this.sessions.get(session.winId) !== session) {
				backend?.dispose();
				return;
			}

			if (!backend) {
				session.status = 'fallback';
				session.pendingInputs.length = 0;
				return;
			}

			session.backend = backend;
			if (session.status === 'booting') {
				session.status = 'running';
			}

			// Replay any lockstep inputs that arrived while the .vab bundle was booting.
			const queued = session.pendingInputs.splice(0);
			for (const pending of queued) {
				if (session.disposed || this.disposed) break;
				this.dispatchToBackend(backend, pending);
			}
		} catch (err) {
			if (session.disposed || this.disposed) return;
			const msg = err instanceof Error ? err.message : String(err);
			session.status = 'error';
			session.lastError = msg;
			session.pendingInputs.length = 0;
			this.onError?.(session.winId, session.exe, msg);
		}
	}

	private dispatchToBackend(
		backend: CoExecBackendHandle,
		ev: CoExecPointerEvent | CoExecKeyEvent | CoExecResizeEvent
	): void {
		if (ev.type === 'pointer') {
			backend.sendPointer(ev);
		} else if (ev.type === 'key') {
			backend.sendKey(ev);
		} else if (ev.type === 'resize') {
			backend.resize(ev.width, ev.height);
		}
	}

	private handlePointer(ev: CoExecPointerEvent): boolean {
		const session = this.sessions.get(ev.winId);
		if (!session || session.disposed || session.status === 'fallback' || session.status === 'error') {
			return false;
		}
		if (session.backend) {
			session.backend.sendPointer(ev);
			return true;
		}
		if (session.pendingInputs.length < MAX_PENDING_INPUTS) {
			session.pendingInputs.push(ev);
		}
		return true;
	}

	private handleKey(ev: CoExecKeyEvent): boolean {
		const session = this.sessions.get(ev.winId);
		if (!session || session.disposed || session.status === 'fallback' || session.status === 'error') {
			return false;
		}
		if (session.backend) {
			session.backend.sendKey(ev);
			return true;
		}
		if (session.pendingInputs.length < MAX_PENDING_INPUTS) {
			session.pendingInputs.push(ev);
		}
		return true;
	}

	private handleResize(ev: CoExecResizeEvent): boolean {
		const session = this.sessions.get(ev.winId);
		if (!session || session.disposed || session.status === 'fallback' || session.status === 'error') {
			return false;
		}
		session.width = ev.width;
		session.height = ev.height;
		if (session.backend) {
			session.backend.resize(ev.width, ev.height);
			return true;
		}
		if (session.pendingInputs.length < MAX_PENDING_INPUTS) {
			session.pendingInputs.push(ev);
		}
		return true;
	}

	private handleClose(ev: CoExecCloseEvent): boolean {
		return this.closeSession(ev.winId);
	}

	private closeSession(winId: number): boolean {
		const session = this.sessions.get(winId);
		if (!session) return false;
		session.disposed = true;
		session.status = 'closed';
		session.pendingInputs.length = 0;
		this.sessions.delete(winId);
		const backend = session.backend;
		session.backend = null;
		try {
			backend?.dispose();
		} catch {
			// Ignore worker teardown errors during close.
		}
		try {
			this.onClearSurface?.(winId);
		} catch {
			// Ignore surface clear errors during close.
		}
		return true;
	}

	private closeAllSessions(): void {
		for (const winId of [...this.sessions.keys()]) {
			this.closeSession(winId);
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.closeAllSessions();
	}
}
