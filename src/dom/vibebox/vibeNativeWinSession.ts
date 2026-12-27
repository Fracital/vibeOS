// Zero-emulation 100% Rust Windows desktop session (vibedos-native) backed by vibe-win in vibe-wasm.
// Runs in both desktop vibebox and web browsers without any x86 emulator or Microsoft EXE/DLL binaries.
import { assetUrl } from '../types';
import { createMemoryDirectoryHandle, safeGetOpfsDirectory } from '../opfs';
import { loadAppBundleIndex, type AppBundleIndex } from '../../nt/appBundles';
import { computePaintedVideoRect, mapClientToGuestCoords } from './core/mouseSync';
import { VmKeyboardTracker, isEditableOrMenuTarget } from './keyboardShortcuts';
import { domCodeToPs2Scancodes } from './vibeDosProtocol';
import { vibeBoxStore, type VmConfig, type VmStorageSlot } from './model';
import { activeVmSessions, type VmSession, type VmSessionCallbacks, type VmSessionStats } from './session';
import { getMountedVmDisk } from '../vmDiskMount';
import { createMountedDiskSource, type ExplorerFsSource } from '../../nt/explorer/explorerFsBridge';
import { ensureOsWasmModulesInitialized } from '../../nt/x86hle/osWasmInit';
import { loadWasmManifest, resolveVersionedWasmUrl } from '../../nt/x86hle/wasmManifest';
import { preloadExplorerWasm } from './explorerWasmHost';
import {
	altSpaceShortcutScancode,
	ctrlShiftEscShortcutScancode,
	printScreenShortcutScancode,
	winMetaShortcutScancode,
	type NativeSnapshotController,
} from './vibeRustEngine';
import { RustCursor } from './vibeRustCursor';
import {
	ElectronWindowsHost,
	resolveWindowsEditionChrome,
	type ElectronWindowsHandle,
} from './electronWindowsBridge';
import {
	WindowCompositorLayer,
	type NativeWindowDescriptor,
	type ShellOverlayState,
} from './windowCompositorLayer';
import { WinSystemAudio, type WinSoundEvent } from './winSystemAudio';
import {
	winGuestStorage,
	type WinGuestIconPosition,
	type WinGuestPrefs,
	type WinGuestStorage,
} from './winGuestPersistence';
import {
	validateReplayDocument,
	verifyLiveSessionAgainstReplay,
	type LiveSessionTraceSample,
	type ReplayDriftFinding,
	type WindowsBootReplay,
} from './winReplayOracle';
import {
	HotResumeHandleTable,
	editionSlugForVm,
	loadEditionSnapshotJson,
	type HotResumeAppAllocation,
	type HotResumeTableSummary,
} from './winSnapshotResume';
import {
	VibeExeCoExecutor,
	normalizeExeFrameRgba,
	type RoutineDivergenceStat,
	type VibeDosBugCheck,
} from './vibeExeCoExecutor';
import { resolveXpAppRoute, type XpAppRoute } from './xpWasmAppRouter';
import { ComWebViewDomHost } from './comWebViewHost';
import { InprocServerActivator, type InprocServerHost } from '../../nt/com/inprocServer';
import type { GuestMemory } from '../../nt/x86hle/memory';
import {
	ROBLOX_BASE_URL,
	ROBLOX_STOMP_ORIGIN,
	encodeStompProxyUrl,
	isRobloxOriginUrl,
	registerWebViewComShims,
	type ComClientRect,
	type WebViewComHostBridge,
	type WebViewComRegistry,
} from '../../nt/com/webViewComShim';

export type WinCursorEraSet = 'win31' | 'win9x' | 'nt4' | 'win2k' | 'xp' | 'win7' | 'win81' | 'win10' | 'win11';

export interface NativeReplayVerificationResult {
	ok: boolean;
	edition: string;
	sample: LiveSessionTraceSample;
	schemaFindings: ReplayDriftFinding[];
	driftFindings: ReplayDriftFinding[];
	findings: ReplayDriftFinding[];
}

type GlobalVerifyReplayFn = (
	replayDoc: WindowsBootReplay,
	extraSample?: Partial<LiveSessionTraceSample>
) => NativeReplayVerificationResult;

interface VibeOsReplayGlobal {
	__vibeosVerifyReplay?: GlobalVerifyReplayFn;
	__vibeosHotResumeState?: HotResumeTableSummary | null;
}

const GUEST_PERSIST_DEBOUNCE_MS = 400;
const GUEST_NOTEPAD_DRAFT_PATH = 'notepad/unsaved.txt';
const SHUTDOWN_AUDIO_DISPOSE_DELAY_MS = 1200;
const WALLPAPER_FRAME1_TIMEOUT_MS = 600;
const VBS2_MAGIC_0 = 0x56; // 'V'
const VBS2_MAGIC_1 = 0x42; // 'B'
const VBS2_MAGIC_2 = 0x53; // 'S'
const VBS2_MAGIC_3 = 0x32; // '2'

export function isVbs2SnapshotBytes(bytes: Uint8Array): boolean {
	return (
		bytes.byteLength >= 4 &&
		bytes[0] === VBS2_MAGIC_0 &&
		bytes[1] === VBS2_MAGIC_1 &&
		bytes[2] === VBS2_MAGIC_2 &&
		bytes[3] === VBS2_MAGIC_3
	);
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
	const handle = timer as unknown as { unref?: () => void };
	handle.unref?.();
}

interface NativeWinWasmExports {
	memory: WebAssembly.Memory;
	vibe_alloc(len: number): number;
	vibe_free(ptr: number, len: number): void;
	vibe_native_win_create(edition: number, width: number, height: number): number;
	vibe_native_win_create_from_name?(namePtr: number, nameLen: number, width: number, height: number): number;
	vibe_native_win_destroy(handle: number): void;
	vibe_native_win_resize(handle: number, width: number, height: number): number;
	vibe_native_win_render(handle: number): number;
	vibe_native_win_width(handle: number): number;
	vibe_native_win_height(handle: number): number;
	vibe_native_win_mouse(handle: number, x: number, y: number, buttons: number): number;
	vibe_native_win_wheel?(handle: number, notches: number): number;
	vibe_native_win_key(handle: number, scancode: number, pressed: number): number;
	vibe_native_win_launch(handle: number, ptr: number, len: number): number;
	vibe_native_win_tick(handle: number, dtMs: number): number;
	vibe_native_win_status_json(handle: number): number;
	vibe_native_win_status_ptr(handle: number): number;
	vibe_native_win_cursor_name?(handle: number): number | string;
	vibe_native_win_cursor_name_len?(handle: number): number;
	vibe_native_win_set_wallpaper_rgba?(handle: number, ptr: number, width: number, height: number): number;
	vibe_native_win_clear_wallpaper?(handle: number): number;
	vibe_native_win_volume?(handle: number): number;
	vibe_native_win_muted?(handle: number): number;
	vibe_native_win_set_icon_rgba?(handle: number, iconId: number, ptr: number, width: number, height: number): number;
	vibe_native_win_set_msstyles_part_rgba?(
		handle: number,
		partId: number,
		ptr: number,
		width: number,
		height: number,
		ml: number,
		mr: number,
		mt: number,
		mb: number
	): number;
	vibe_native_win_set_font_atlas_rgba?(
		handle: number,
		ptr: number,
		atlasW: number,
		atlasH: number,
		widthsPtr: number
	): number;
	vibe_native_win_set_font_atlas_variant_rgba?(
		handle: number,
		variant: number,
		ptr: number,
		atlasW: number,
		atlasH: number,
		widthsPtr: number
	): number;
	vibe_native_win_set_mono_font_atlas_rgba?(
		handle: number,
		ptr: number,
		atlasW: number,
		atlasH: number,
		cellW: number
	): number;
	vibe_native_win_wallpaper_preset?(handle: number): number;
	vibe_native_win_set_clock?(
		handle: number,
		year: number,
		month: number,
		day: number,
		hour: number,
		minute: number
	): number;
	vibe_native_win_take_host_launch?(handle: number, outPtr: number, maxLen: number): number;
	vibe_native_win_set_exe_surface?(
		handle: number,
		winId: number,
		ptr: number,
		width: number,
		height: number
	): number;
	vibe_native_win_clear_exe_surface?(handle: number, winId: number): number;
	vibe_native_win_poll_exe_events?(handle: number, outPtr: number, maxLen: number): number;
	vibe_native_win_save_snapshot?(handle: number): number;
	vibe_native_win_snapshot_ptr?(handle: number): number;
	vibe_native_win_restore_snapshot?(handle: number, ptr: number, len: number): number;
}

function matchNativeWinEditionText(text: string): number | null {
	if (!text) return null;
	// IDs match edition_with_sub_from_id() in rust/crates/vibe-wasm/src/native_win.rs
	// (0..=12 for Win31..Win11, 13=Win101, 14=Win203, 15=Win30).
	if (text.includes('win101') || text.includes('windows 1.')) return 13;
	if (text.includes('win203') || text.includes('windows 2.') || text.includes('win2.')) return 14;
	if (text.includes('win30') || text.includes('windows 3.0')) return 15;
	if (text.includes('win31') || text.includes('windows 3')) return 0;
	if (text.includes('win95') || text.includes('windows 95')) return 1;
	if (text.includes('winme') || text.includes('windows me')) return 3;
	if (text.includes('win98') || text.includes('windows 98')) return 2;
	if (text.includes('winnt4') || text.includes('winnt3') || text.includes('winnt') || text.includes('windows nt')) return 4;
	if (text.includes('wince') || text.includes('windows ce') || text.includes('embedded compact')) return 5;
	if (text.includes('winxp') || text.includes('windows xp') || text.includes('sandboxp')) return 6;
	if (text.includes('win2k') || text.includes('windows 2000')) return 5;
	if (text.includes('vista')) return 7;
	if (text.includes('tiny7') || text.includes('win7') || text.includes('windows 7')) return 8;
	if (text.includes('tiny81') || text.includes('win81') || text.includes('windows 8.1')) return 10;
	if (text.includes('win8') || text.includes('windows 8')) return 9;
	if (text.includes('tiny11') || text.includes('win11') || text.includes('windows 11')) return 12;
	if (text.includes('tiny10') || text.includes('win10') || text.includes('windows 10')) return 11;
	return null;
}

export function nativeWinEditionIdForVm(vm: Pick<VmConfig, 'presetKey' | 'osFamily' | 'name'>): number {
	// Check presetKey and name before coarse osFamily so e.g. winme (osFamily: 'win98')
	// and winxp (osFamily: 'win2k') never get shadowed by their fallback family.
	return (
		matchNativeWinEditionText((vm.presetKey ?? '').toLowerCase()) ??
		matchNativeWinEditionText((vm.name ?? '').toLowerCase()) ??
		matchNativeWinEditionText((vm.osFamily ?? '').toLowerCase()) ??
		11
	);
}

export function cursorEraSetForVm(vm: Pick<VmConfig, 'presetKey' | 'osFamily' | 'name'>): WinCursorEraSet {
	switch (nativeWinEditionIdForVm(vm)) {
		case 0:
		case 13:
		case 14:
		case 15:
			return 'win31';
		case 1:
		case 2:
		case 3:
			return 'win9x';
		case 4:
			return 'nt4';
		case 5:
			return 'win2k';
		case 6:
			return 'xp';
		case 7:
		case 8:
			return 'win7';
		case 9:
		case 10:
			return 'win81';
		case 12:
			return 'win11';
		case 11:
		default:
			return 'win10';
	}
}

export function wallpaperUrlForEdition(editionId: number): string | null {
	switch (editionId) {
		case 6:
			return '/icons/windows-real/wallpapers/winxp-bliss.jpg';
		case 7:
		case 8:
			return '/icons/windows-real/wallpapers/win7-img0.jpg';
		case 9:
		case 10:
			return '/icons/windows-real/wallpapers/win81-img0.jpg';
		case 11:
			return '/icons/windows-real/wallpapers/win10-img0.jpg';
		case 12:
			return '/icons/windows-real/wallpapers/win11-img0.jpg';
		default:
			return null;
	}
}

export function wallpaperThumbnailUrlForEdition(editionId: number): string | null {
	switch (editionId) {
		case 6:
			return '/icons/windows-real/thumbnails/winxp-bliss-256.jpg';
		case 7:
		case 8:
			return '/icons/windows-real/thumbnails/win7-img0-256.jpg';
		case 9:
		case 10:
			return '/icons/windows-real/thumbnails/win81-img0-256.jpg';
		case 11:
			return '/icons/windows-real/thumbnails/win10-img0-256.jpg';
		case 12:
			return '/icons/windows-real/thumbnails/win11-img0-256.jpg';
		default:
			return null;
	}
}

export interface ThumbnailManifestEntry {
	source: string;
	kind: 'wallpaper' | 'icon';
	thumbnails: Record<string, { path: string; width: number; height: number }>;
}

export interface ThumbnailManifest {
	version: number;
	root: string;
	entries: Record<string, ThumbnailManifestEntry>;
}

let cachedThumbnailManifest: Promise<ThumbnailManifest | null> | null = null;

export function loadThumbnailManifest(): Promise<ThumbnailManifest | null> {
	if (cachedThumbnailManifest) return cachedThumbnailManifest;
	cachedThumbnailManifest = (async () => {
		if (typeof fetch !== 'function') return null;
		try {
			const res = await fetch(assetUrl('/icons/windows-real/thumbnails/manifest.json'));
			if (!res.ok) return null;
			return (await res.json()) as ThumbnailManifest;
		} catch {
			return null;
		}
	})();
	return cachedThumbnailManifest;
}

export async function resolveThumbnailUrl(sourceKey: string, sizeKey: string): Promise<string | null> {
	const manifest = await loadThumbnailManifest();
	const entry = manifest?.entries?.[sourceKey];
	return entry?.thumbnails?.[sizeKey]?.path ?? null;
}

export function wallpaperUrlForPreset(presetId: number, editionId: number): string | null {
	switch (presetId) {
		case 0:
			return wallpaperUrlForEdition(editionId);
		case 1:
			return null;
		case 2:
			return '/icons/windows-real/wallpapers/winxp-bliss.jpg';
		case 3:
			return '/icons/windows-real/wallpapers/win7-img0.jpg';
		case 4:
			return '/icons/windows-real/wallpapers/win81-img0.jpg';
		case 5:
			return '/icons/windows-real/wallpapers/win10-img0.jpg';
		case 6:
			return '/icons/windows-real/wallpapers/win11-img0.jpg';
		default:
			return wallpaperUrlForEdition(editionId);
	}
}

export interface NativeIconSpec {
	iconId: number;
	name: string;
	urls: string[];
	maxW?: number;
	maxH?: number;
}

export function iconSlugForEdition(editionId: number): string {
	switch (editionId) {
		case 0:
		case 13:
		case 14:
		case 15:
			return 'win31';
		case 1:
			return 'win95';
		case 2:
			return 'win98';
		case 3:
			return 'winme';
		case 4:
			return 'winnt4';
		case 5:
			return 'win2k';
		case 6:
			return 'winxp';
		case 7:
		case 8:
			return 'win7';
		case 9:
		case 10:
			return 'win81';
		case 12:
			return 'win11';
		case 11:
		default:
			return 'win10';
	}
}

export function appIconUrl(appId: string, size: 16 | 24 | 32 | 48 = 48): string {
	return `/icons/windows-real/apps/${appId}-${size}.png`;
}

export function appIconUrls(appId: string, preferredSize: 16 | 24 | 32 | 48 = 48): string[] {
	const fallbackOrder: Record<16 | 24 | 32 | 48, (16 | 24 | 32 | 48)[]> = {
		16: [16, 24, 32, 48],
		24: [24, 32, 16, 48],
		32: [32, 48, 24, 16],
		48: [48, 32, 24, 16],
	};
	return [
		...fallbackOrder[preferredSize].map((s) => appIconUrl(appId, s)),
		`/icons/windows-real/apps/${appId}.png`,
	];
}

export interface AppIconManifestEntry {
	bundle: string;
	exe: string;
	nativeSizes: string[];
	path: string;
	sizes: Record<string, string>;
}

export type AppIconManifest = Record<string, AppIconManifestEntry>;

let cachedAppIconManifest: Promise<AppIconManifest | null> | null = null;

export function loadAppIconManifest(): Promise<AppIconManifest | null> {
	if (cachedAppIconManifest) return cachedAppIconManifest;
	cachedAppIconManifest = (async () => {
		if (typeof fetch !== 'function') return null;
		try {
			const res = await fetch(assetUrl('/icons/windows-real/apps/manifest.json'));
			if (!res.ok) return null;
			return (await res.json()) as AppIconManifest;
		} catch {
			return null;
		}
	})();
	return cachedAppIconManifest;
}

export async function resolveAppIconUrl(appId: string, size: 16 | 24 | 32 | 48 = 48): Promise<string | null> {
	const manifest = await loadAppIconManifest();
	const entry = manifest?.[appId];
	if (!entry) return null;
	return entry.sizes?.[String(size)] ?? entry.path ?? null;
}

/**
 * Resolves a Windows executable name, catalog ID, or bundle slug (e.g.
 * `audacity.exe`, `doukutsu.exe`, `winamp`, `vapp-dev-cpp@win2k`) into the
 * matching host launch token (`vapp-*` bundle key or Electron/builtin ID).
 */
export function resolveCatalogHostLaunchId(
	rawAppId: string,
	bundleIndex: AppBundleIndex | null,
	iconManifest: AppIconManifest | null
): string {
	const trimmed = rawAppId.trim().replace(/^["']|["']$/g, '');
	if (!trimmed) return '';
	const lower = trimmed.toLowerCase();
	if (lower.startsWith('vapp-')) {
		return trimmed;
	}
	const bundles = bundleIndex?.bundles;
	if (bundles) {
		if (bundles[trimmed]) return trimmed;
		const exactBundle = Object.keys(bundles).find((k) => k.toLowerCase() === lower);
		if (exactBundle) return exactBundle;
	}
	const base = lower.split(/[\\/]/).pop() ?? lower;
	const stem = base.replace(/\.(exe|com|msc|cpl|bat|cmd)$/i, '');
	if (iconManifest) {
		for (const [slug, entry] of Object.entries(iconManifest)) {
			const exeLower = entry.exe.trim().toLowerCase();
			const exeStem = exeLower.replace(/\.(exe|com|msc|cpl|bat|cmd)$/i, '');
			if (exeLower === base || exeStem === stem || slug.toLowerCase() === `vapp-${stem}`) {
				return entry.bundle || slug;
			}
		}
	}
	if (bundles) {
		const vappPrefix = `vapp-${stem}@`;
		const matched = Object.keys(bundles).find((k) => k.toLowerCase().startsWith(vappPrefix));
		if (matched) return matched;
	}
	return trimmed;
}

// Visual-style 9-slice part IDs matching rust/crates/vibe-wasm/src/native_win.rs (0..=8).
// Exact parity with vibe-wasm prevents push-button sprites from colliding with
// Start button or taskbar background slots on WinXP, Win8.1, Win10, and Win11.
export const MSSTYLES_PART_TASKBAR_STRIP = 0;
export const MSSTYLES_PART_START_BUTTON = 1;
export const MSSTYLES_PART_PUSH_BUTTON = 2;
export const MSSTYLES_PART_PUSH_BUTTON_HOVER = 3;
export const MSSTYLES_PART_PUSH_BUTTON_PRESSED = 4;
export const MSSTYLES_PART_WINDOW_CAPTION = 5;
export const MSSTYLES_PART_TASKBAND_ITEM = 6;
export const MSSTYLES_PART_START_BUTTON_HOVER = 7;
export const MSSTYLES_PART_START_BUTTON_PRESSED = 8;

// Semantic aliases mapped to the exact vibe-wasm ABI part IDs above.
export const MSSTYLES_PART_TASKBAR_BG = MSSTYLES_PART_TASKBAR_STRIP;
export const MSSTYLES_PART_START_BUTTON_NORMAL = MSSTYLES_PART_START_BUTTON;
export const MSSTYLES_PART_START_BUTTON_HOT = MSSTYLES_PART_START_BUTTON_HOVER;
export const MSSTYLES_PART_TASKBAND_BTN_NORMAL = MSSTYLES_PART_TASKBAND_ITEM;
export const MSSTYLES_PART_PUSHBUTTON_NORMAL = MSSTYLES_PART_PUSH_BUTTON;
export const MSSTYLES_PART_PUSHBUTTON_HOT = MSSTYLES_PART_PUSH_BUTTON_HOVER;
export const MSSTYLES_PART_PUSHBUTTON_PRESSED = MSSTYLES_PART_PUSH_BUTTON_PRESSED;

export interface MsstylesManifestPart {
	file: string;
	role: string;
	sourceType?: string;
	msstylesClass?: string;
	partId?: number;
	stateId?: number;
	width: number;
	height: number;
	frameWidth?: number;
	frameHeight?: number;
	imageCount?: number;
	imageLayout?: 'vertical' | 'horizontal';
	sizingType?: string;
	sizingMargins: [number, number, number, number];
	contentMargins?: [number, number, number, number];
}

export interface MsstylesManifestTheme {
	edition: string;
	partCount: number;
	parts: Record<string, MsstylesManifestPart>;
}

export interface MsstylesManifest {
	schemaVersion: number;
	totalParts: number;
	themes: Record<string, MsstylesManifestTheme>;
}

export interface NativeMsstylesPartSpec {
	partId: number;
	name: string;
	url: string;
	width: number;
	height: number;
	sizingMargins: [number, number, number, number];
}

let cachedMsstylesManifest: Promise<MsstylesManifest | null> | null = null;

export function loadMsstylesManifest(): Promise<MsstylesManifest | null> {
	if (cachedMsstylesManifest) return cachedMsstylesManifest;
	cachedMsstylesManifest = (async () => {
		if (typeof fetch !== 'function') return null;
		try {
			const res = await fetch(assetUrl('/icons/windows-real/msstyles/manifest.json'));
			if (!res.ok) return null;
			return (await res.json()) as MsstylesManifest;
		} catch {
			return null;
		}
	})();
	return cachedMsstylesManifest;
}

export function msstylesPartSpecsForEdition(editionId: number, manifest: MsstylesManifest): NativeMsstylesPartSpec[] {
	const slug = iconSlugForEdition(editionId);
	const theme = manifest.themes?.[slug];
	const aeroTheme = editionId === 7 || editionId === 8 ? manifest.themes?.['win7-aero'] : undefined;
	if (!theme && !aeroTheme) return [];

	const specs: NativeMsstylesPartSpec[] = [];
	const pushPart = (partId: number, name: string, part: MsstylesManifestPart | undefined): void => {
		if (!part || !part.file) return;
		const m = Array.isArray(part.sizingMargins) && part.sizingMargins.length >= 4
			? part.sizingMargins
			: ([0, 0, 0, 0] as [number, number, number, number]);
		specs.push({
			partId,
			name,
			url: `/icons/windows-real/msstyles/${part.file}`,
			width: Math.max(1, Math.round(Number(part.width) || 0)),
			height: Math.max(1, Math.round(Number(part.height) || 0)),
			sizingMargins: [
				Math.max(0, Math.round(Number(m[0]) || 0)),
				Math.max(0, Math.round(Number(m[1]) || 0)),
				Math.max(0, Math.round(Number(m[2]) || 0)),
				Math.max(0, Math.round(Number(m[3]) || 0)),
			],
		});
	};

	const parts = theme?.parts;
	const aeroParts = aeroTheme?.parts;

	// Taskbar strip 9-slice part.
	pushPart(
		MSSTYLES_PART_TASKBAR_BG,
		'taskbar-strip',
		parts?.['taskbar-bottom'] ?? parts?.['taskbar-basic-bottom']
	);

	// Start button / orb 9-slice parts (Win7/Vista Aero orb only; never map
	// startpanel-top or push-button sprites onto the Start button slot).
	pushPart(MSSTYLES_PART_START_BUTTON_NORMAL, 'start-button', aeroParts?.['start-orb-normal']);
	pushPart(MSSTYLES_PART_START_BUTTON_HOT, 'start-button-hover', aeroParts?.['start-orb-hover']);
	pushPart(MSSTYLES_PART_START_BUTTON_PRESSED, 'start-button-pressed', aeroParts?.['start-orb-pressed']);

	// Taskband button 9-slice part when available for the edition.
	pushPart(MSSTYLES_PART_TASKBAND_BTN_NORMAL, 'taskband-item', parts?.['taskband-item']);

	// Push button 9-slice parts (single-state sprites only; skip multi-frame strips).
	const singlePushButton =
		parts?.['button-normal'] ??
		(parts?.['button-push'] && (parts['button-push'].imageCount ?? 1) === 1 ? parts['button-push'] : undefined);
	pushPart(MSSTYLES_PART_PUSHBUTTON_NORMAL, 'push-button', singlePushButton);
	pushPart(MSSTYLES_PART_PUSHBUTTON_HOT, 'push-button-hover', parts?.['button-hover']);
	pushPart(MSSTYLES_PART_PUSHBUTTON_PRESSED, 'push-button-pressed', parts?.['button-pressed']);

	return specs;
}

export function iconSpecsForEdition(editionId: number): NativeIconSpec[] {
	const slug = iconSlugForEdition(editionId);
	const isClassic32 =
		slug === 'win95' || slug === 'win98' || slug === 'winme' || slug === 'winnt4' || slug === 'win2k';
	const isWin31 = slug === 'win31';
	const p = (dir: string, file: string): string => `/icons/windows-real/${dir}/${file}`;
	const uniq = (list: string[]): string[] => Array.from(new Set(list));

	const standard = (base: string, classicBase = base): string[] =>
		isClassic32
			? uniq([p(slug, `${classicBase}-32.png`), p(slug, `${base}.png`), p('winxp', `${base}.png`), p('win7', `${base}.png`)])
			: uniq([p(slug, `${base}.png`), p(slug, `${classicBase}-32.png`), p('win7', `${base}.png`), p('winxp', `${base}.png`)]);

	return [
		{ iconId: 0, name: 'computer', urls: standard('computer') },
		{
			iconId: 1,
			name: 'recycle-bin-empty',
			urls: isClassic32
				? uniq([p(slug, 'recycle-bin-32.png'), p(slug, 'recycle-bin-empty.png'), p('winxp', 'recycle-bin-empty.png')])
				: uniq([p(slug, 'recycle-bin-empty.png'), p(slug, 'recycle-bin-32.png'), p('win7', 'recycle-bin-empty.png'), p('winxp', 'recycle-bin-empty.png')]),
		},
		{
			iconId: 2,
			name: 'cmd',
			urls: isWin31
				? uniq([p('win31', 'ms-dos.png'), p('win95', 'ms-dos-32.png'), p('winxp', 'cmd.png')])
				: slug === 'winnt4' || slug === 'win2k'
					? uniq([p(slug, 'command-prompt-32.png'), p(slug, 'cmd.png'), p('winxp', 'cmd.png')])
					: isClassic32
						? uniq([p(slug, 'ms-dos-32.png'), p(slug, 'command-prompt-32.png'), p('winxp', 'cmd.png')])
						: uniq([p(slug, 'cmd.png'), p(slug, 'cmd-32.png'), p('win7', 'cmd.png'), p('winxp', 'cmd.png')]),
		},
		{ iconId: 3, name: 'notepad', urls: standard('notepad') },
		{
			iconId: 4,
			name: 'explorer',
			urls: isWin31
				? uniq([p('win31', 'file-manager.png'), p('win31', 'folder.png'), p('win7', 'explorer.png')])
				: isClassic32
					? uniq([p(slug, 'explorer-32.png'), p(slug, 'explorer.png'), p('win7', 'explorer.png')])
					: uniq([p(slug, 'explorer.png'), p(slug, 'explorer-32.png'), p('win7', 'explorer.png'), p('winxp', 'folder.png')]),
		},
		{ iconId: 5, name: 'folder', urls: standard('folder') },
		{ iconId: 6, name: 'control-panel', urls: standard('control-panel') },
		{ iconId: 7, name: 'network', urls: standard('network') },
		{ iconId: 8, name: 'calc', urls: standard('calc') },
		{
			iconId: 9,
			name: 'mspaint',
			urls: isWin31
				? uniq([p('win31', 'paintbrush.png'), p('win95', 'paint-32.png'), p('winxp', 'mspaint.png')])
				: isClassic32
					? uniq([p(slug, 'paint-32.png'), p(slug, 'mspaint.png'), p('winxp', 'mspaint.png')])
					: uniq([p(slug, 'mspaint.png'), p(slug, 'paint-32.png'), p('win7', 'mspaint.png'), p('winxp', 'mspaint.png')]),
		},
		{
			iconId: 10,
			name: 'taskmgr',
			urls: isClassic32
				? uniq([p(slug, 'taskmgr-32.png'), p(slug, 'taskmgr.png'), p('win2k', 'taskmgr-32.png')])
				: uniq([p(slug, 'taskmgr.png'), p(slug, 'taskmgr-32.png'), p('win2k', 'taskmgr-32.png')]),
		},
		{
			iconId: 11,
			name: 'browser',
			urls: isClassic32
				? uniq([p(slug, 'iexplore-32.png'), p(slug, 'browser.png'), p('win2k', 'iexplore-32.png')])
				: slug === 'win10' || slug === 'win11'
					? uniq([p(slug, 'browser.png'), p('win11', 'browser.png'), p('win7', 'browser.png')])
					: uniq([p(slug, 'browser.png'), p('win7', 'browser.png'), p(slug, 'iexplore-32.png'), p('win2k', 'iexplore-32.png')]),
		},
		{
			iconId: 12,
			name: 'run',
			urls: isClassic32
				? uniq([p(slug, 'run-32.png'), p(slug, 'run.png'), p('win2k', 'run-32.png')])
				: uniq([p(slug, 'run.png'), p(slug, 'run-32.png'), p('win2k', 'run-32.png')]),
		},
		{
			iconId: 13,
			name: 'help',
			urls: isWin31
				? uniq([p('win31', 'winhelp.png'), p('win2k', 'help-32.png')])
				: isClassic32
					? uniq([p(slug, 'help-32.png'), p(slug, 'help.png'), p('win2k', 'help-32.png')])
					: uniq([p(slug, 'help.png'), p(slug, 'help-32.png'), p('win2k', 'help-32.png')]),
		},
		{
			iconId: 14,
			name: 'search',
			urls: isClassic32
				? uniq([p(slug, 'find-menu-32.png'), p(slug, 'search.png'), p('common', 'search.png')])
				: uniq([p(slug, 'search.png'), p('common', 'search.png'), p('win2k', 'find-menu-32.png')]),
		},
		{
			iconId: 15,
			name: 'favorites',
			urls: uniq([p(slug, 'favorites.png'), p(slug, 'favorites-32.png'), p(slug, 'user-folder.png'), p('win7', 'user-folder.png'), p('win2k', 'folder-open-32.png')]),
		},
		{
			iconId: 16,
			name: 'libraries',
			urls: uniq([p(slug, 'libraries.png'), p(slug, 'libraries-32.png'), p(slug, 'user-folder.png'), p('win7', 'user-folder.png'), p(slug, 'folder.png'), p(slug, 'folder-32.png')]),
		},
		{
			iconId: 17,
			name: 'hard-disk',
			urls: isWin31
				? uniq([p('win31', 'hard-disk.png'), p('win95', 'hard-disk-32.png')])
				: isClassic32
					? uniq([p(slug, 'hard-disk-32.png'), p(slug, 'hard-disk-16.png'), p('win7', 'hard-disk-16.png')])
					: uniq([p(slug, 'hard-disk.png'), p(slug, 'hard-disk-16.png'), p('win7', 'hard-disk-16.png'), p('winxp', 'hard-disk-16.png')]),
		},
		{
			iconId: 18,
			name: 'cd-drive',
			urls: uniq([p(slug, 'cd-drive.png'), p(slug, 'cd-drive-32.png'), p(slug, 'cd-drive-16.png'), p('win7', 'cd-drive-16.png'), p('winxp', 'cd-drive-16.png')]),
		},
		{
			iconId: 19,
			name: 'floppy',
			urls: uniq([p(slug, 'floppy.png'), p(slug, 'floppy-32.png'), p(slug, 'floppy-16.png'), p('win7', 'floppy-16.png'), p('winxp', 'floppy-16.png')]),
		},
		{
			iconId: 20,
			name: 'user_avatar',
			urls: ['/electron-apps/claude/avatar.png'],
		},
		{
			iconId: 21,
			name: 'start-orb-normal',
			urls: ['/icons/windows-real/win7-aero/start-orb-normal.png'],
			maxW: 54,
			maxH: 54,
		},
		{
			iconId: 22,
			name: 'start-orb-hover',
			urls: ['/icons/windows-real/win7-aero/start-orb-hover.png'],
			maxW: 54,
			maxH: 54,
		},
		{
			iconId: 23,
			name: 'start-orb-pressed',
			urls: ['/icons/windows-real/win7-aero/start-orb-pressed.png'],
			maxW: 54,
			maxH: 54,
		},
		...(isClassic32 || isWin31
			? [
					{
						iconId: 24,
						name: 'start-flag',
						urls: uniq([p(slug, 'start-flag.png'), p('win2k', 'start-flag.png'), p('win95', 'start-flag.png')]),
						maxW: 48,
						maxH: 48,
					},
				]
			: []),
		...(slug === 'win11' || slug === 'win10' || slug === 'win81' || slug === 'win7' || slug === 'winxp'
			? [
					{
						iconId: 25,
						name: 'about-banner',
						urls:
							slug === 'win11'
								? ['/icons/windows-real/banners/win11-about-banner.png']
								: slug === 'win10'
									? ['/icons/windows-real/banners/win10-about-banner.png']
									: slug === 'win81'
										? ['/icons/windows-real/banners/win81-about-banner.png']
										: slug === 'winxp'
											? ['/icons/windows-xp/winxp-about-banner.png']
											: ['/icons/windows-real/banners/win7-about-banner.png'],
						maxW: 414,
						maxH: 96,
					},
				]
			: []),
		{
			iconId: 26,
			name: 'powershell',
			urls: ['/icons/windows-real/common/powershell.png'],
			maxW: 48,
			maxH: 48,
		},
		{
			iconId: 43,
			name: 'vscode',
			urls: ['/electron-apps/vscode/icon.png'],
			maxW: 48,
			maxH: 48,
		},
		{
			iconId: 44,
			name: 'claude',
			urls: ['/electron-apps/claude/icon.png'],
			maxW: 48,
			maxH: 48,
		},
		{
			iconId: 45,
			name: 'cursor',
			urls: ['/electron-apps/cursor/icon.png'],
			maxW: 48,
			maxH: 48,
		},
		{
			iconId: 46,
			name: 'opencode',
			urls: ['/electron-apps/opencode/icon.png'],
			maxW: 48,
			maxH: 48,
		},
		{
			iconId: 47,
			name: 'antigravity',
			urls: ['/electron-apps/antigravity/icon.png'],
			maxW: 48,
			maxH: 48,
		},
		{
			iconId: 48,
			name: 'vesktop',
			urls: ['/electron-apps/vesktop/icon.png'],
			maxW: 48,
			maxH: 48,
		},
		{
			iconId: 49,
			name: 'prism-launcher',
			urls: ['/icons/minecraft-1.12.2.png'],
			maxW: 48,
			maxH: 48,
		},
		...(editionId === 7 || editionId === 8
			? [
					{ iconId: 27, name: 'aero-cap-min-normal', urls: ['/icons/windows-real/win7-aero/caption-min-normal.png'], maxW: 32, maxH: 24 },
					{ iconId: 28, name: 'aero-cap-min-hover', urls: ['/icons/windows-real/win7-aero/caption-min-hover.png'], maxW: 32, maxH: 24 },
					{ iconId: 29, name: 'aero-cap-min-pressed', urls: ['/icons/windows-real/win7-aero/caption-min-pressed.png'], maxW: 32, maxH: 24 },
					{ iconId: 30, name: 'aero-cap-min-inactive', urls: ['/icons/windows-real/win7-aero/caption-min-inactive.png'], maxW: 32, maxH: 24 },
					{ iconId: 31, name: 'aero-cap-max-normal', urls: ['/icons/windows-real/win7-aero/caption-max-normal.png'], maxW: 32, maxH: 24 },
					{ iconId: 32, name: 'aero-cap-max-hover', urls: ['/icons/windows-real/win7-aero/caption-max-hover.png'], maxW: 32, maxH: 24 },
					{ iconId: 33, name: 'aero-cap-max-pressed', urls: ['/icons/windows-real/win7-aero/caption-max-pressed.png'], maxW: 32, maxH: 24 },
					{ iconId: 34, name: 'aero-cap-max-inactive', urls: ['/icons/windows-real/win7-aero/caption-max-inactive.png'], maxW: 32, maxH: 24 },
					{ iconId: 35, name: 'aero-cap-restore-normal', urls: ['/icons/windows-real/win7-aero/caption-restore-normal.png'], maxW: 32, maxH: 24 },
					{ iconId: 36, name: 'aero-cap-restore-hover', urls: ['/icons/windows-real/win7-aero/caption-restore-hover.png'], maxW: 32, maxH: 24 },
					{ iconId: 37, name: 'aero-cap-restore-pressed', urls: ['/icons/windows-real/win7-aero/caption-restore-pressed.png'], maxW: 32, maxH: 24 },
					{ iconId: 38, name: 'aero-cap-restore-inactive', urls: ['/icons/windows-real/win7-aero/caption-restore-inactive.png'], maxW: 32, maxH: 24 },
					{ iconId: 39, name: 'aero-cap-close-normal', urls: ['/icons/windows-real/win7-aero/caption-close-normal.png'], maxW: 52, maxH: 24 },
					{ iconId: 40, name: 'aero-cap-close-hover', urls: ['/icons/windows-real/win7-aero/caption-close-hover.png'], maxW: 52, maxH: 24 },
					{ iconId: 41, name: 'aero-cap-close-pressed', urls: ['/icons/windows-real/win7-aero/caption-close-pressed.png'], maxW: 52, maxH: 24 },
					{ iconId: 42, name: 'aero-cap-close-inactive', urls: ['/icons/windows-real/win7-aero/caption-close-inactive.png'], maxW: 52, maxH: 24 },
				]
			: []),
	];
}

export interface EditionIconAtlas {
	slug: string;
	icons16: Map<string, string>;
	icons32: Map<string, string>;
}

export interface CplIconAtlas {
	slug: string;
	icons16: Map<string, string>;
	icons32: Map<string, string>;
	icons48: Map<string, string>;
}

const EDITION_SOURCES_MANIFEST_SLUGS = new Set(['win31', 'win95', 'win98', 'winme', 'winnt4', 'win2k']);
const CPL_SOURCES_MANIFEST_SLUGS = new Set([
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
]);

export function smallIconSpecsForEdition(editionId: number): NativeIconSpec[] {
	const slug = iconSlugForEdition(editionId);
	const isClassic32 =
		slug === 'win95' || slug === 'win98' || slug === 'winme' || slug === 'winnt4' || slug === 'win2k';
	const isWin31 = slug === 'win31';
	const p = (dir: string, file: string): string => `/icons/windows-real/${dir}/${file}`;
	const uniq = (list: string[]): string[] => Array.from(new Set(list));

	const small = (base: string, classicBase = base): string[] =>
		isClassic32
			? uniq([p(slug, `${classicBase}-16.png`), p(slug, `${classicBase}-32.png`), p('winxp', `${base}.png`)])
			: uniq([p(slug, `${base}-16.png`), p(slug, `${base}.png`), p('win7', `${base}.png`), p('winxp', `${base}.png`)]);

	return [
		{ iconId: 0, name: 'computer', urls: small('computer'), maxW: 16, maxH: 16 },
		{
			iconId: 1,
			name: 'recycle-bin-empty',
			urls: isClassic32
				? uniq([p(slug, 'recycle-bin-16.png'), p(slug, 'recycle-bin-32.png')])
				: uniq([p(slug, 'recycle-bin-empty-16.png'), p(slug, 'recycle-bin-empty.png')]),
			maxW: 16,
			maxH: 16,
		},
		{
			iconId: 2,
			name: 'cmd',
			urls: isWin31
				? uniq([p('win31', 'ms-dos.png'), p('win95', 'ms-dos-16.png')])
				: slug === 'winnt4' || slug === 'win2k'
					? uniq([p(slug, 'command-prompt-16.png'), p(slug, 'ms-dos-16.png'), p(slug, 'command-prompt-32.png')])
					: isClassic32
						? uniq([p(slug, 'ms-dos-16.png'), p(slug, 'ms-dos-32.png')])
						: small('cmd'),
			maxW: 16,
			maxH: 16,
		},
		{ iconId: 3, name: 'notepad', urls: small('notepad'), maxW: 16, maxH: 16 },
		{
			iconId: 4,
			name: 'explorer',
			urls: isWin31 ? uniq([p('win31', 'file-manager.png'), p('win31', 'folder.png')]) : small('explorer'),
			maxW: 16,
			maxH: 16,
		},
		{ iconId: 5, name: 'folder', urls: small('folder'), maxW: 16, maxH: 16 },
		{ iconId: 6, name: 'control-panel', urls: small('control-panel'), maxW: 16, maxH: 16 },
		{ iconId: 7, name: 'network', urls: small('network'), maxW: 16, maxH: 16 },
		{ iconId: 8, name: 'calc', urls: small('calc'), maxW: 16, maxH: 16 },
		{
			iconId: 9,
			name: 'mspaint',
			urls: isWin31 ? uniq([p('win31', 'paintbrush.png'), p('win95', 'paint-16.png')]) : small('mspaint', 'paint'),
			maxW: 16,
			maxH: 16,
		},
		{ iconId: 10, name: 'taskmgr', urls: small('taskmgr'), maxW: 16, maxH: 16 },
		{ iconId: 11, name: 'browser', urls: small('browser', 'iexplore'), maxW: 16, maxH: 16 },
		{ iconId: 12, name: 'run', urls: small('run'), maxW: 16, maxH: 16 },
		{
			iconId: 13,
			name: 'help',
			urls: isWin31 ? uniq([p('win31', 'winhelp.png'), p('win2k', 'help-16.png')]) : small('help'),
			maxW: 16,
			maxH: 16,
		},
		{ iconId: 14, name: 'search', urls: small('search', 'find-menu'), maxW: 16, maxH: 16 },
		{ iconId: 17, name: 'hard-disk', urls: small('hard-disk'), maxW: 16, maxH: 16 },
		{ iconId: 18, name: 'cd-drive', urls: small('cd-drive'), maxW: 16, maxH: 16 },
		{ iconId: 19, name: 'floppy', urls: small('floppy'), maxW: 16, maxH: 16 },
	];
}

export function cplIconUrl(editionId: number, applet: string, size: 16 | 32 | 48 = 32): string {
	const slug = iconSlugForEdition(editionId);
	if (slug === 'win31') {
		return `/icons/windows-real/win31/${applet}.png`;
	}
	return `/icons/windows-real/cpl/${slug}/${applet}-${size}.png`;
}

const cachedEditionIconAtlases = new Map<string, Promise<EditionIconAtlas>>();
const cachedCplIconAtlases = new Map<string, Promise<CplIconAtlas>>();

export function loadEditionIconManifest(editionId: number): Promise<EditionIconAtlas> {
	const slug = iconSlugForEdition(editionId);
	const existing = cachedEditionIconAtlases.get(slug);
	if (existing) return existing;
	const promise = (async (): Promise<EditionIconAtlas> => {
		const atlas: EditionIconAtlas = { slug, icons16: new Map(), icons32: new Map() };
		if (!EDITION_SOURCES_MANIFEST_SLUGS.has(slug) || typeof fetch !== 'function') {
			return atlas;
		}
		try {
			const res = await fetch(assetUrl(`/icons/windows-real/${slug}/sources.json`));
			if (!res.ok) return atlas;
			const data = (await res.json()) as { sources?: Record<string, unknown> };
			const sources = data?.sources;
			if (sources && typeof sources === 'object') {
				for (const filename of Object.keys(sources)) {
					const url = `/icons/windows-real/${slug}/${filename}`;
					if (filename.endsWith('-16.png')) {
						atlas.icons16.set(filename.slice(0, -'-16.png'.length), url);
					} else if (filename.endsWith('-32.png')) {
						atlas.icons32.set(filename.slice(0, -'-32.png'.length), url);
					} else if (filename.endsWith('.png')) {
						atlas.icons32.set(filename.slice(0, -'.png'.length), url);
					}
				}
			}
		} catch {
			// Ignore fetch errors in headless/offline environments.
		}
		return atlas;
	})();
	cachedEditionIconAtlases.set(slug, promise);
	return promise;
}

export function loadCplIconManifest(editionId: number): Promise<CplIconAtlas> {
	const slug = iconSlugForEdition(editionId);
	const existing = cachedCplIconAtlases.get(slug);
	if (existing) return existing;
	const promise = (async (): Promise<CplIconAtlas> => {
		const atlas: CplIconAtlas = { slug, icons16: new Map(), icons32: new Map(), icons48: new Map() };
		if (!CPL_SOURCES_MANIFEST_SLUGS.has(slug) || typeof fetch !== 'function') {
			return atlas;
		}
		const manifestUrls = [`/icons/windows-real/cpl/${slug}/sources.json`];
		if (slug === 'winxp') {
			manifestUrls.push('/icons/windows-real/cpl/winxp/categories.json');
		}
		for (const manifestUrl of manifestUrls) {
			try {
				const res = await fetch(assetUrl(manifestUrl));
				if (!res.ok) continue;
				const data = (await res.json()) as { sources?: Record<string, unknown> };
				const sources = data?.sources;
				if (sources && typeof sources === 'object') {
					for (const filename of Object.keys(sources)) {
						const url = `/icons/windows-real/cpl/${slug}/${filename}`;
						if (filename.endsWith('-16.png')) {
							atlas.icons16.set(filename.slice(0, -'-16.png'.length), url);
						} else if (filename.endsWith('-32.png')) {
							atlas.icons32.set(filename.slice(0, -'-32.png'.length), url);
						} else if (filename.endsWith('-48.png')) {
							atlas.icons48.set(filename.slice(0, -'-48.png'.length), url);
						}
					}
				}
			} catch {
				// Ignore fetch errors in headless/offline environments.
			}
		}
		return atlas;
	})();
	cachedCplIconAtlases.set(slug, promise);
	return promise;
}

export function mapNativeCursorName(raw: string | null | undefined): string {
	switch ((raw ?? '').trim().toLowerCase()) {
		case '':
		case 'default':
		case 'auto':
		case 'none':
		case 'arrow':
			return 'arrow';
		case 'text':
		case 'ibeam':
			return 'ibeam';
		case 'pointer':
		case 'hand':
			return 'hand';
		case 'ew-resize':
		case 'col-resize':
		case 'e-resize':
		case 'w-resize':
		case 'sizewe':
			return 'sizewe';
		case 'ns-resize':
		case 'row-resize':
		case 'n-resize':
		case 's-resize':
		case 'sizens':
			return 'sizens';
		case 'nwse-resize':
		case 'nw-resize':
		case 'se-resize':
		case 'sizenwse':
			return 'sizenwse';
		case 'nesw-resize':
		case 'ne-resize':
		case 'sw-resize':
		case 'sizenesw':
			return 'sizenesw';
		case 'move':
		case 'all-scroll':
		case 'sizeall':
			return 'sizeall';
		case 'wait':
			return 'wait';
		case 'progress':
		case 'appstarting':
			return 'appstarting';
		case 'not-allowed':
		case 'no-drop':
		case 'no':
			return 'no';
		case 'crosshair':
		case 'cross':
			return 'cross';
		case 'help':
			return 'help';
		default:
			return 'arrow';
	}
}

export function isNativeWinPreset(vm: Pick<VmConfig, 'presetKey' | 'osFamily' | 'name'>): boolean {
	if (vm.presetKey === 'vibedos-native') return true;
	const text = `${vm.presetKey ?? ''} ${vm.osFamily ?? ''} ${vm.name ?? ''}`.toLowerCase();
	if (/(reactos|freedos|msdos|ms-dos|dos330|dos60|linux|ubuntu|debian|alpine|kolibri|haiku|serenity|redox|bsd|minix|plan9)/.test(text)) {
		return false;
	}
	return /^(win101|win203|win30|win31|win95|win98|winme|winnt|winnt3|winnt4|win2k|winxp|winvista|win7|win8|win81|win10|win11)$/.test(
		vm.osFamily
	) || /(windows|win101|win203|win30|win31|win95|win98|winme|winnt|win2k|winxp|vista|tiny7|tiny81|tiny10|tiny11)/.test(text);
}

// US keyboard layout map for sendText/sendKeys.
const NATIVE_TEXT_KEYS: ReadonlyMap<string, { code: string; shift: boolean }> = (() => {
	const m = new Map<string, { code: string; shift: boolean }>();
	const pairs: [string, string, string][] = [
		['`', '~', 'Backquote'], ['-', '_', 'Minus'], ['=', '+', 'Equal'], ['[', '{', 'BracketLeft'],
		[']', '}', 'BracketRight'], ['\\', '|', 'Backslash'], [';', ':', 'Semicolon'], ["'", '"', 'Quote'],
		[',', '<', 'Comma'], ['.', '>', 'Period'], ['/', '?', 'Slash'],
	];
	')!@#$%^&*('.split('').forEach((e, i) => pairs.push([String(i), e, `Digit${i}`]));
	for (let c = 0; c < 26; c++) {
		const lower = String.fromCharCode(97 + c);
		pairs.push([lower, lower.toUpperCase(), `Key${lower.toUpperCase()}`]);
	}
	pairs.forEach(([plain, shifted, code]) => {
		m.set(plain, { code, shift: false });
		m.set(shifted, { code, shift: true });
	});
	m.set(' ', { code: 'Space', shift: false });
	m.set('\n', { code: 'Enter', shift: false });
	m.set('\r', { code: 'Enter', shift: false });
	m.set('\t', { code: 'Tab', shift: false });
	return m;
})();

interface DecodedRgbaImage {
	width: number;
	height: number;
	rgba: Uint8Array;
}

interface RasterizedFontAtlas {
	atlasW: number;
	atlasH: number;
	rgba: Uint8Array;
	widths: Uint8Array;
}

interface RasterizedMonoFontAtlas {
	atlasW: number;
	atlasH: number;
	cellW: number;
	rgba: Uint8Array;
}

interface EraFontSpec {
	key: string;
	family: string;
	url: string;
	boldUrl?: string;
	sizePx: number;
	fallback: string;
}

const FONT_ATLAS_VARIANT_REGULAR = 0;
const FONT_ATLAS_VARIANT_BOLD = 1;
const FONT_ATLAS_VARIANT_SMALL = 2;
const FONT_ATLAS_VARIANT_LARGE = 3;

interface FontAtlasVariantSpec {
	variant: number;
	weight: string;
	sizePx: number;
	cellW: number;
	cellH: number;
	baselineY: number;
}

function fontAtlasVariantSpec(spec: EraFontSpec, variant: number): FontAtlasVariantSpec {
	switch (variant) {
		case FONT_ATLAS_VARIANT_BOLD:
			return {
				variant,
				weight: 'bold',
				sizePx: spec.sizePx,
				cellW: 16,
				cellH: 16,
				baselineY: 12,
			};
		case FONT_ATLAS_VARIANT_SMALL:
			return {
				variant,
				weight: 'normal',
				sizePx: Math.max(9, spec.sizePx - 2),
				cellW: 14,
				cellH: 14,
				baselineY: 11,
			};
		case FONT_ATLAS_VARIANT_LARGE:
			return {
				variant,
				weight: '600',
				sizePx: 22,
				cellW: 24,
				cellH: 28,
				baselineY: 22,
			};
		case FONT_ATLAS_VARIANT_REGULAR:
		default:
			return {
				variant: FONT_ATLAS_VARIANT_REGULAR,
				weight: 'normal',
				sizePx: spec.sizePx,
				cellW: 16,
				cellH: 16,
				baselineY: 12,
			};
	}
}

export type WindowsFontSmoothingMode =
	| 'aliased-1bit'
	| 'cleartype-gdi-rgb'
	| 'directwrite-cleartype';

export function fontSmoothingModeForEdition(editionId: number): WindowsFontSmoothingMode {
	if (editionId <= 5 || (editionId >= 13 && editionId <= 15)) return 'aliased-1bit';
	if (editionId <= 7) return 'cleartype-gdi-rgb';
	return 'directwrite-cleartype';
}

export function thresholdAliased1BitAtlasRgba(srcRgba: Uint8Array, threshold = 118): Uint8Array {
	const out = new Uint8Array(srcRgba.length);
	for (let i = 0; i + 3 < srcRgba.length; i += 4) {
		const on = srcRgba[i + 3]! >= threshold ? 255 : 0;
		out[i] = on;
		out[i + 1] = on;
		out[i + 2] = on;
		out[i + 3] = on;
	}
	return out;
}

export function filterClearType3xRowToRgba(
	src3xRgba: Uint8Array,
	widthPx: number,
	heightPx: number,
	cellW = widthPx
): Uint8Array {
	const out = new Uint8Array(widthPx * heightPx * 4);
	if (widthPx <= 0 || heightPx <= 0) return out;
	const width3x = widthPx * 3;
	const safeCellW = cellW > 0 ? cellW : widthPx;
	const rowSub = new Uint8Array(width3x);

	for (let y = 0; y < heightPx; y++) {
		const srcRowBase = y * width3x * 4;
		for (let sx = 0; sx < width3x; sx++) {
			const aIdx = srcRowBase + sx * 4 + 3;
			rowSub[sx] = aIdx < src3xRgba.length ? src3xRgba[aIdx]! : 0;
		}
		const dstRowBase = y * widthPx * 4;
		for (let x = 0; x < widthPx; x++) {
			const cellStart = Math.floor(x / safeCellW) * safeCellW * 3;
			const cellEnd = Math.min(width3x, cellStart + safeCellW * 3);
			const baseSub = x * 3;
			let covR = 0;
			let covG = 0;
			let covB = 0;
			for (let ch = 0; ch < 3; ch++) {
				const idx = baseSub + ch;
				const sM2 = idx - 2 >= cellStart && idx - 2 < cellEnd ? rowSub[idx - 2]! : 0;
				const sM1 = idx - 1 >= cellStart && idx - 1 < cellEnd ? rowSub[idx - 1]! : 0;
				const s0 = idx >= cellStart && idx < cellEnd ? rowSub[idx]! : 0;
				const sP1 = idx + 1 >= cellStart && idx + 1 < cellEnd ? rowSub[idx + 1]! : 0;
				const sP2 = idx + 2 >= cellStart && idx + 2 < cellEnd ? rowSub[idx + 2]! : 0;
				const filtered = Math.min(
					255,
					Math.floor((28 * sM2 + 56 * sM1 + 85 * s0 + 56 * sP1 + 28 * sP2 + 126) / 253)
				);
				if (ch === 0) covR = filtered;
				else if (ch === 1) covG = filtered;
				else covB = filtered;
			}
			const dstIdx = dstRowBase + x * 4;
			out[dstIdx] = covR;
			out[dstIdx + 1] = covG;
			out[dstIdx + 2] = covB;
			out[dstIdx + 3] = Math.max(covR, covG, covB);
		}
	}
	return out;
}

function eraFontSpecForEdition(editionId: number): EraFontSpec | null {
	if (editionId < 0) return null;
	if (editionId <= 4 || (editionId >= 13 && editionId <= 15)) {
		return {
			key: 'micross-11',
			family: 'VibeWinMicross',
			url: '/fonts/win/micross.ttf',
			sizePx: 11,
			fallback: '"MS Sans Serif", "Microsoft Sans Serif", sans-serif',
		};
	}
	if (editionId <= 6) {
		return {
			key: 'tahoma-11',
			family: 'VibeWinTahoma',
			url: '/fonts/win/tahoma.ttf',
			boldUrl: '/fonts/win/tahomabd.ttf',
			sizePx: 11,
			fallback: '"Tahoma", sans-serif',
		};
	}
	return {
		key: 'segoeui-12',
		family: 'VibeWinSegoeUI',
		url: '/fonts/win/segoeui.ttf',
		boldUrl: '/fonts/win/segoeuib.ttf',
		sizePx: 12,
		fallback: '"Segoe UI", "Tahoma", sans-serif',
	};
}

function eraMonoFontSpecForEdition(editionId: number): EraFontSpec {
	if (editionId <= 5 || (editionId >= 13 && editionId <= 15)) {
		return {
			key: 'lucon-14',
			family: 'VibeWinLucon',
			url: '/fonts/win/lucon.ttf',
			sizePx: 14,
			fallback: '"Fixedsys", "Lucida Console", "Courier New", monospace',
		};
	}
	if (editionId <= 6) {
		return {
			key: 'lucon-14',
			family: 'VibeWinLucon',
			url: '/fonts/win/lucon.ttf',
			sizePx: 14,
			fallback: '"Lucida Console", "Courier New", monospace',
		};
	}
	return {
		key: 'consola-14',
		family: 'VibeWinConsolas',
		url: '/fonts/win/consola.ttf',
		sizePx: 14,
		fallback: '"Consolas", "Lucida Console", monospace',
	};
}

let cachedNativeModule: Promise<WebAssembly.Module> | null = null;
const cachedFontFaces = new Map<string, Promise<boolean>>();
const cachedFontAtlases = new Map<string, Promise<RasterizedFontAtlas | null>>();
const cachedMonoFontAtlases = new Map<string, Promise<RasterizedMonoFontAtlas | null>>();
const cachedWallpapers = new Map<string, Promise<DecodedRgbaImage | null>>();
const cachedIcons = new Map<string, Promise<DecodedRgbaImage | null>>();
const cachedMsstylesParts = new Map<string, Promise<DecodedRgbaImage | null>>();

function loadEraFontFace(spec: EraFontSpec): Promise<boolean> {
	let p = cachedFontFaces.get(spec.key);
	if (p) return p;
	p = (async () => {
		if (typeof FontFace === 'undefined' || typeof document === 'undefined' || !document.fonts) {
			return false;
		}
		try {
			const face = new FontFace(spec.family, `url("${assetUrl(spec.url)}")`, { weight: '400' });
			const loaded = await face.load();
			document.fonts.add(loaded);
			if (spec.boldUrl) {
				try {
					const boldFace = new FontFace(spec.family, `url("${assetUrl(spec.boldUrl)}")`, { weight: '700' });
					const loadedBold = await boldFace.load();
					document.fonts.add(loadedBold);
				} catch {
					// Fall back to synthesized bold if the bold font file fails to load.
				}
			}
			return true;
		} catch {
			return false;
		}
	})();
	cachedFontFaces.set(spec.key, p);
	return p;
}

function getOrBuildFontAtlas(
	editionId: number,
	variant = FONT_ATLAS_VARIANT_REGULAR
): Promise<RasterizedFontAtlas | null> {
	const spec = eraFontSpecForEdition(editionId);
	if (!spec) return Promise.resolve(null);
	const v = fontAtlasVariantSpec(spec, variant);
	const smoothingMode = fontSmoothingModeForEdition(editionId);
	const cacheKey = `${spec.key}:${smoothingMode}:v${v.variant}`;
	let p = cachedFontAtlases.get(cacheKey);
	if (p) return p;
	p = (async () => {
		if (typeof document === 'undefined') return null;
		const loaded = await loadEraFontFace(spec);
		try {
			const { cellW, cellH, baselineY, sizePx, weight } = v;
			const count = 95;
			const atlasW = count * cellW;
			const atlasH = cellH;
			const isAliased = smoothingMode === 'aliased-1bit';
			const canvas = document.createElement('canvas');
			canvas.width = isAliased ? atlasW : atlasW * 3;
			canvas.height = atlasH;
			const ctx = canvas.getContext('2d');
			if (!ctx) return null;
			ctx.clearRect(0, 0, canvas.width, atlasH);
			ctx.imageSmoothingEnabled = !isAliased;
			const fontPrefix = weight === 'normal' ? `${sizePx}px` : `${weight} ${sizePx}px`;
			ctx.font = loaded
				? `${fontPrefix} "${spec.family}", ${spec.fallback}`
				: `${fontPrefix} ${spec.fallback}`;
			ctx.fillStyle = '#ffffff';
			ctx.textBaseline = 'alphabetic';
			ctx.textAlign = 'left';
			const widths = new Uint8Array(count);
			for (let i = 0; i < count; i++) {
				const ch = String.fromCharCode(32 + i);
				const m = ctx.measureText(ch);
				// Use ceil so fractional advances never cram adjacent glyphs together,
				// and clamp to [3, cellW - 1] so wide characters (W, M, m, @) never clip.
				const adv = Math.max(3, Math.min(cellW - 1, Math.ceil(m.width)));
				widths[i] = adv;
			}
			if (!isAliased) {
				ctx.scale(3, 1);
			}
			for (let i = 1; i < count; i++) {
				const ch = String.fromCharCode(32 + i);
				const cellX = Math.round(i * cellW);
				ctx.save();
				ctx.beginPath();
				ctx.rect(cellX, 0, cellW, atlasH);
				ctx.clip();
				ctx.fillText(ch, cellX, Math.round(baselineY));
				ctx.restore();
			}
			const img = ctx.getImageData(0, 0, canvas.width, atlasH).data;
			const rawBytes = new Uint8Array(img.buffer, img.byteOffset, img.byteLength);
			const rgba = isAliased
				? thresholdAliased1BitAtlasRgba(rawBytes, 118)
				: filterClearType3xRowToRgba(rawBytes, atlasW, atlasH, cellW);
			return {
				atlasW,
				atlasH,
				rgba,
				widths,
			};
		} catch {
			return null;
		}
	})();
	cachedFontAtlases.set(cacheKey, p);
	return p;
}

function getOrBuildMonoFontAtlas(editionId: number): Promise<RasterizedMonoFontAtlas | null> {
	const spec = eraMonoFontSpecForEdition(editionId);
	const smoothingMode = fontSmoothingModeForEdition(editionId);
	const cacheKey = `${spec.key}:${smoothingMode}`;
	let p = cachedMonoFontAtlases.get(cacheKey);
	if (p) return p;
	p = (async () => {
		if (typeof document === 'undefined') return null;
		const loaded = await loadEraFontFace(spec);
		try {
			const cellW = 8;
			const cellH = 16;
			const count = 95;
			const atlasW = count * cellW;
			const atlasH = cellH;
			const isAliased = smoothingMode === 'aliased-1bit';
			const canvas = document.createElement('canvas');
			canvas.width = isAliased ? atlasW : atlasW * 3;
			canvas.height = atlasH;
			const ctx = canvas.getContext('2d');
			if (!ctx) return null;
			ctx.clearRect(0, 0, canvas.width, atlasH);
			ctx.imageSmoothingEnabled = !isAliased;
			ctx.font = loaded
				? `${spec.sizePx}px "${spec.family}", ${spec.fallback}`
				: `${spec.sizePx}px ${spec.fallback}`;
			ctx.fillStyle = '#ffffff';
			ctx.textBaseline = 'alphabetic';
			ctx.textAlign = 'left';
			if (!isAliased) {
				ctx.scale(3, 1);
			}
			for (let i = 1; i < count; i++) {
				const ch = String.fromCharCode(32 + i);
				const cellX = Math.round(i * cellW);
				ctx.save();
				ctx.beginPath();
				ctx.rect(cellX, 0, cellW, atlasH);
				ctx.clip();
				ctx.fillText(ch, cellX, 13);
				ctx.restore();
			}
			const img = ctx.getImageData(0, 0, canvas.width, atlasH).data;
			const rawBytes = new Uint8Array(img.buffer, img.byteOffset, img.byteLength);
			const rgba = isAliased
				? thresholdAliased1BitAtlasRgba(rawBytes, 118)
				: filterClearType3xRowToRgba(rawBytes, atlasW, atlasH, cellW);
			return {
				atlasW,
				atlasH,
				cellW,
				rgba,
			};
		} catch {
			return null;
		}
	})();
	cachedMonoFontAtlases.set(cacheKey, p);
	return p;
}

function decodeImageRgba(url: string, maxW: number, maxH: number): Promise<DecodedRgbaImage | null> {
	return new Promise((resolve) => {
		if (typeof Image === 'undefined' || typeof document === 'undefined') {
			resolve(null);
			return;
		}
		const img = new Image();
		img.crossOrigin = 'anonymous';
		img.onload = () => {
			try {
				const nw = img.naturalWidth || img.width;
				const nh = img.naturalHeight || img.height;
				if (nw <= 0 || nh <= 0) {
					resolve(null);
					return;
				}
				const scale = Math.min(1, maxW / nw, maxH / nh);
				const w = Math.max(1, Math.round(nw * scale));
				const h = Math.max(1, Math.round(nh * scale));
				const c = document.createElement('canvas');
				c.width = w;
				c.height = h;
				const cx = c.getContext('2d');
				if (!cx) {
					resolve(null);
					return;
				}
				cx.drawImage(img, 0, 0, w, h);
				const data = cx.getImageData(0, 0, w, h).data;
				resolve({ width: w, height: h, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) });
			} catch {
				resolve(null);
			}
		};
		img.onerror = () => resolve(null);
		img.src = assetUrl(url);
	});
}

function loadWallpaperRgba(url: string, targetW = 1280, targetH = 720): Promise<DecodedRgbaImage | null> {
	const maxW = Math.max(1280, Math.min(2560, Math.round(targetW)));
	const maxH = Math.max(720, Math.min(2560, Math.round(targetH)));
	const key = `${url}@${maxW}x${maxH}`;
	let p = cachedWallpapers.get(key);
	if (p) return p;
	p = decodeImageRgba(url, maxW, maxH);
	cachedWallpapers.set(key, p);
	return p;
}

function loadIconRgba(url: string, maxW = 48, maxH = 48): Promise<DecodedRgbaImage | null> {
	const key = `${url}@${maxW}x${maxH}`;
	let p = cachedIcons.get(key);
	if (p) return p;
	p = decodeImageRgba(url, maxW, maxH);
	cachedIcons.set(key, p);
	return p;
}

async function loadFirstIconRgba(urls: string[], maxW = 48, maxH = 48): Promise<DecodedRgbaImage | null> {
	for (const url of urls) {
		const decoded = await loadIconRgba(url, maxW, maxH);
		if (decoded) return decoded;
	}
	return null;
}

function loadMsstylesPartRgba(url: string, nativeW: number, nativeH: number): Promise<DecodedRgbaImage | null> {
	let p = cachedMsstylesParts.get(url);
	if (p) return p;
	// Decode at native bitmap dimensions so 9-slice sizingMargins stay pixel-exact.
	const maxW = Math.max(1024, nativeW);
	const maxH = Math.max(1024, nativeH);
	p = decodeImageRgba(url, maxW, maxH);
	cachedMsstylesParts.set(url, p);
	return p;
}

const VIBE_NATIVE_WIN_WASM_URL = '/vibedos-wasm/vibe-native-win.wasm';

function loadNativeWinWasmModule(): Promise<WebAssembly.Module> {
	if (cachedNativeModule) return cachedNativeModule;
	cachedNativeModule = (async () => {
		const manifest = await loadWasmManifest(assetUrl);
		const url = resolveVersionedWasmUrl(assetUrl(VIBE_NATIVE_WIN_WASM_URL), manifest);
		const res = await fetch(url);
		if (!res.ok) throw new Error(`${VIBE_NATIVE_WIN_WASM_URL}: HTTP ${res.status} ${res.statusText}`.trim());
		if (
			typeof WebAssembly.compileStreaming === 'function' &&
			res.headers?.get?.('content-type')?.includes('application/wasm')
		) {
			return await WebAssembly.compileStreaming(res);
		}
		return await WebAssembly.compile(await res.arrayBuffer());
	})();
	cachedNativeModule.catch(() => {
		cachedNativeModule = null;
	});
	return cachedNativeModule;
}

const NATIVE_SNAPSHOT_DIR = 'vibebox-native-snapshots';
const NATIVE_SNAPSHOT_EXT = '.vbs2';

export interface NativeWinSnapshotStorage {
	save(key: string, bytes: Uint8Array): Promise<boolean>;
	load(key: string): Promise<Uint8Array | null>;
	clear(key: string): Promise<boolean>;
}

function sanitizeSnapshotStorageKey(key: string): string {
	const cleaned = key.trim().replace(/[^a-zA-Z0-9._-]/g, '_');
	return cleaned.length > 0 ? cleaned.slice(0, 96) : 'default';
}

export class OpfsNativeWinSnapshotStorage implements NativeWinSnapshotStorage {
	private rootPromise: Promise<FileSystemDirectoryHandle> | null = null;
	private memoryFallback: FileSystemDirectoryHandle | null = null;
	private readonly getOpfsRoot: () => Promise<FileSystemDirectoryHandle | null>;

	constructor(getOpfsRoot: () => Promise<FileSystemDirectoryHandle | null> = safeGetOpfsDirectory) {
		this.getOpfsRoot = getOpfsRoot;
	}

	private async getRootDir(): Promise<FileSystemDirectoryHandle> {
		if (!this.rootPromise) {
			this.rootPromise = (async () => {
				try {
					const opfs = await this.getOpfsRoot();
					if (opfs) return opfs;
				} catch {
					// Private browsing or blocked OPFS falls back to ephemeral in-memory storage.
				}
				if (!this.memoryFallback) {
					this.memoryFallback = createMemoryDirectoryHandle(NATIVE_SNAPSHOT_DIR);
				}
				return this.memoryFallback;
			})();
		}
		return this.rootPromise;
	}

	private async getSnapshotDir(create: boolean): Promise<FileSystemDirectoryHandle | null> {
		try {
			const root = await this.getRootDir();
			return await root.getDirectoryHandle(NATIVE_SNAPSHOT_DIR, { create });
		} catch {
			return null;
		}
	}

	async save(key: string, bytes: Uint8Array): Promise<boolean> {
		if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return false;
		const fileName = `${sanitizeSnapshotStorageKey(key)}${NATIVE_SNAPSHOT_EXT}`;
		try {
			const dir = await this.getSnapshotDir(true);
			if (!dir) return false;
			const fh = await dir.getFileHandle(fileName, { create: true });
			const writable = await fh.createWritable();
			try {
				const copy = new Uint8Array(bytes.byteLength);
				copy.set(bytes);
				await writable.write(copy);
				await writable.close();
				return true;
			} catch {
				try {
					await writable.abort();
				} catch {
					// Ignore abort failure on already closed stream.
				}
				return false;
			}
		} catch {
			return false;
		}
	}

	async load(key: string): Promise<Uint8Array | null> {
		const fileName = `${sanitizeSnapshotStorageKey(key)}${NATIVE_SNAPSHOT_EXT}`;
		try {
			const dir = await this.getSnapshotDir(false);
			if (!dir) return null;
			const fh = await dir.getFileHandle(fileName, { create: false });
			const file = await fh.getFile();
			const buf = await file.arrayBuffer();
			if (buf.byteLength === 0) return null;
			return new Uint8Array(buf);
		} catch {
			return null;
		}
	}

	async clear(key: string): Promise<boolean> {
		const fileName = `${sanitizeSnapshotStorageKey(key)}${NATIVE_SNAPSHOT_EXT}`;
		try {
			const dir = await this.getSnapshotDir(false);
			if (!dir) return false;
			await dir.removeEntry(fileName);
			return true;
		} catch {
			return false;
		}
	}
}

export const nativeWinSnapshotStorage = new OpfsNativeWinSnapshotStorage();

export class VibeNativeWinSession implements VmSession, NativeSnapshotController {
	readonly vmId: string;
	readonly config: VmConfig;
	readonly engine = 'vibedos' as const;
	readonly exeReplacementDefault = true;

	private wasm: NativeWinWasmExports | null = null;
	private readonly exeCoExecutor: VibeExeCoExecutor;
	private activeParityBugCheck: VibeDosBugCheck | null = null;
	private bugCheckOverlayEl: HTMLElement | null = null;
	private bugCheckKeyListener: ((ev: KeyboardEvent) => void) | null = null;
	private handle = 0;
	private callbacks: VmSessionCallbacks = {};
	private container: HTMLElement | null = null;
	private canvas: HTMLCanvasElement | null = null;
	private ctx: CanvasRenderingContext2D | null = null;
	private cleanup: (() => void)[] = [];
	private rafId = 0;
	private paintRafId = 0;
	private moveRafId = 0;
	private hasPendingMove = false;
	private pendingMoveX = 0;
	private pendingMoveY = 0;
	private pendingMoveButtons = 0;
	private lastTickMs = 0;
	private running = false;
	private paused = false;
	private focused = true;
	private destroyed = false;
	private keyboardEnabled = true;
	private mouseEnabled = true;
	private audioMuted = true;
	private audioVolume = 0.75;
	private lastWasmVolume: number | null = null;
	private lastWasmMuted: boolean | null = null;
	private wallpaperUploadSeq = 0;
	private activeWallpaperUrl: string | null = null;
	private activeWallpaperImage: DecodedRgbaImage | null = null;
	private startedAt: number | null = null;
	private width = 1024;
	private height = 768;
	private buttons = 0;
	private lastGuestX = 0;
	private lastGuestY = 0;
	private lastSentX = -1;
	private lastSentY = -1;
	private lastSentButtons = -1;
	private paintedFrames = 0;
	private cachedImageData: ImageData | null = null;
	private cachedImageW = 0;
	private cachedImageH = 0;
	private hostFps = 60;
	private fpsWindowStart = 0;
	private fpsWindowTicks = 0;
	private lastPreview: string | null = null;
	private lastScreenshot: string | null = null;
	private readonly keyTracker = new VmKeyboardTracker();
	private readonly cursorEraSet: WinCursorEraSet;
	private readonly cursor: RustCursor;
	private lastCursorShape: string | null = null;
	private editionId = 11;
	private lastWallpaperPreset = 0;
	private cachedBundleIndex: AppBundleIndex | null = null;
	private cachedAppIconManifest: AppIconManifest | null = null;
	private compositor: WindowCompositorLayer | null = null;
	private comWebViewHost: WebViewComHostBridge | null = null;
	private comWebViewHostOwned = false;
	private comWebViewRegistry: WebViewComRegistry | null = null;
	private comActivator: InprocServerActivator | null = null;
	private readonly mountedWebViews = new Map<
		number,
		{
			viewId: number;
			exe: string;
			kind: 'webbrowser2' | 'webview2' | 'supermium';
			url: string;
			proxiedUrl: string;
			rect: ComClientRect;
		}
	>();
	private nextComWebViewId = 1;
	private readonly trackedElectronWindows = new Map<string, ElectronWindowsHandle>();
	private readonly statusDecoder = new TextDecoder();
	private readonly systemAudio: WinSystemAudio;
	private startupChimePending = false;
	private audioUnlocked = false;
	private audioShutdownDisposeTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly guestStorage: WinGuestStorage = winGuestStorage;
	private nativeSnapshotStorage: NativeWinSnapshotStorage = nativeWinSnapshotStorage;
	private persistedPrefs: WinGuestPrefs = {};
	private persistedNotepadText: string | null = null;
	private prefsPersistTimer: ReturnType<typeof setTimeout> | null = null;
	private notepadPersistTimer: ReturnType<typeof setTimeout> | null = null;
	private prefsDirty = false;
	private notepadDirty = false;
	private lastStartOpen = false;
	private lastContextMenuOpen = false;
	private lastTrayFlyout = 'none';
	private boundVerifyReplay: GlobalVerifyReplayFn | null = null;
	private hotResumeTable: HotResumeHandleTable | null = null;
	private hotResumeHydrationSeq = 0;
	private forwardNativePointer:
		| ((
				type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'wheel' | 'contextmenu',
				ev: Event
		  ) => void)
		| null = null;

	constructor(config: VmConfig) {
		this.vmId = config.id;
		this.config = config;
		this.editionId = nativeWinEditionIdForVm(config);
		this.audioMuted = !config.audioEnabled;
		this.systemAudio = new WinSystemAudio({ muted: this.audioMuted });
		this.audioVolume = this.systemAudio.getVolume();
		this.cursorEraSet = cursorEraSetForVm(config);
		const isAeroEra =
			this.cursorEraSet === 'win7' ||
			this.cursorEraSet === 'win81' ||
			this.cursorEraSet === 'win10' ||
			this.cursorEraSet === 'win11';
		this.cursor = new RustCursor(() => this.canvas, true, isAeroEra, false);
		this.exeCoExecutor = new VibeExeCoExecutor({
			enabled: this.exeReplacementDefault,
			strictParityMode: true,
			edition: iconSlugForEdition(this.editionId),
			onSurface: (winId, rgba, w, h) => this.pushExeSurface(winId, rgba, w, h),
			onClearSurface: (winId) => this.clearExeSurface(winId),
			onShellExecute: (cmd) => {
				void this.launchNativeCommand(cmd);
				return true;
			},
			onBugCheck: (bugCheck) => this.handleExeParityBugCheck(bugCheck),
			onBugCheckPushedPast: (bugCheck) => this.handleExeParityBugCheckPushedPast(bugCheck),
		});
	}

	getExeCoExecutor(): VibeExeCoExecutor {
		return this.exeCoExecutor;
	}

	getActiveParityBugCheck(): VibeDosBugCheck | null {
		return this.activeParityBugCheck;
	}

	pushPastParityBugCheck(bugCheckId?: string): VibeDosBugCheck | null {
		return this.exeCoExecutor.pushPastBugCheck(bugCheckId);
	}

	getRankedParityDivergences(): RoutineDivergenceStat[] {
		return this.exeCoExecutor.getRankedDivergingRoutines();
	}

	private handleExeParityBugCheck(bugCheck: VibeDosBugCheck): void {
		if (this.destroyed) return;
		this.activeParityBugCheck = bugCheck;
		this.renderParityBugCheckOverlay(bugCheck);
	}

	private handleExeParityBugCheckPushedPast(_bugCheck: VibeDosBugCheck): void {
		const next = this.exeCoExecutor.getActiveBugCheck();
		this.activeParityBugCheck = next;
		if (next) {
			this.renderParityBugCheckOverlay(next);
		} else {
			this.dismissParityBugCheckOverlay();
		}
	}

	private dismissParityBugCheckOverlay(): void {
		if (this.bugCheckKeyListener && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
			document.removeEventListener('keydown', this.bugCheckKeyListener, true);
		}
		this.bugCheckKeyListener = null;
		if (this.bugCheckOverlayEl) {
			if (typeof this.bugCheckOverlayEl.remove === 'function') {
				this.bugCheckOverlayEl.remove();
			} else if (this.bugCheckOverlayEl.parentNode && typeof this.bugCheckOverlayEl.parentNode.removeChild === 'function') {
				this.bugCheckOverlayEl.parentNode.removeChild(this.bugCheckOverlayEl);
			}
			this.bugCheckOverlayEl = null;
		}
	}

	private renderParityBugCheckOverlay(bugCheck: VibeDosBugCheck): void {
		this.dismissParityBugCheckOverlay();
		const host = this.container;
		if (!host || typeof document === 'undefined' || typeof document.createElement !== 'function') {
			return;
		}
		const overlay = document.createElement('div');
		if (!overlay || typeof overlay.setAttribute !== 'function') {
			return;
		}
		const isModern = this.editionId >= 9;
		overlay.className = 'vibedos-bsod-parity-overlay';
		overlay.setAttribute('role', 'alertdialog');
		overlay.setAttribute('aria-label', `vibeDOS BugCheck ${bugCheck.stopCode} ${bugCheck.bugCheckName}`);
		overlay.setAttribute('data-stop-code', bugCheck.stopCode);
		overlay.setAttribute('data-bugcheck-id', bugCheck.id);
		overlay.setAttribute('data-exe-name', bugCheck.exeName);
		overlay.setAttribute('data-routine-name', bugCheck.routineName);
		if (overlay.style) {
			overlay.style.position = 'absolute';
			overlay.style.inset = '0';
			overlay.style.zIndex = '9999';
			overlay.style.background = isModern ? '#0078D7' : '#0000AA';
			overlay.style.color = '#FFFFFF';
			overlay.style.fontFamily = '"Lucida Console", "Consolas", "Courier New", monospace';
			overlay.style.fontSize = '13px';
			overlay.style.lineHeight = '1.5';
			overlay.style.padding = '28px 36px';
			overlay.style.overflow = 'auto';
			overlay.style.display = 'flex';
			overlay.style.flexDirection = 'column';
			overlay.style.justifyContent = 'space-between';
			overlay.style.boxSizing = 'border-box';
		}

		const body = document.createElement('pre');
		if (body.style) {
			body.style.margin = '0';
			body.style.whiteSpace = 'pre-wrap';
			body.style.wordBreak = 'break-word';
			body.style.fontFamily = 'inherit';
		}
		const lines = [
			'A parity divergence has been detected and vibeDOS halted to protect 1:1 Windows fidelity.',
			'',
			`${bugCheck.bugCheckName}`,
			'',
			`*** STOP: ${bugCheck.stopCode} (${bugCheck.divergenceKind.toUpperCase()}, SCORE=${bugCheck.divergenceScore.toFixed(2)}, WIN=${bugCheck.winId})`,
			`*** ${bugCheck.exeName} - Routine ${bugCheck.routineName}`,
			`*** IMPLEMENTATION STATUS: ${bugCheck.implementationStatus}`,
			'',
			`EXPECTED (REAL EXE TRACE): ${bugCheck.expectedTrace}`,
			`ACTUAL   (FAKE APP TRACE): ${bugCheck.actualTrace}`,
			'',
			'Press ENTER or click "Push past bugcheck & log routine" to log this routine and continue execution.',
		];
		body.textContent = lines.join('\n');

		const actions = document.createElement('div');
		if (actions.style) {
			actions.style.marginTop = '20px';
			actions.style.display = 'flex';
			actions.style.gap = '12px';
			actions.style.alignItems = 'center';
		}

		const pushBtn = document.createElement('button');
		pushBtn.type = 'button';
		pushBtn.className = 'vibedos-bsod-push-past-btn';
		pushBtn.textContent = 'Push past bugcheck & log routine';
		if (pushBtn.style) {
			pushBtn.style.background = '#FFFFFF';
			pushBtn.style.color = isModern ? '#0078D7' : '#0000AA';
			pushBtn.style.border = '2px solid #FFFFFF';
			pushBtn.style.padding = '8px 16px';
			pushBtn.style.fontFamily = 'inherit';
			pushBtn.style.fontWeight = 'bold';
			pushBtn.style.cursor = 'pointer';
		}
		if (typeof pushBtn.addEventListener === 'function') {
			pushBtn.addEventListener('click', () => {
				this.pushPastParityBugCheck(bugCheck.id);
			});
		}

		if (typeof actions.appendChild === 'function') {
			actions.appendChild(pushBtn);
		}
		if (typeof overlay.appendChild === 'function') {
			overlay.appendChild(body);
			overlay.appendChild(actions);
		}
		if (typeof host.appendChild === 'function') {
			host.appendChild(overlay);
			this.bugCheckOverlayEl = overlay;
		}

		if (typeof document.addEventListener === 'function') {
			this.bugCheckKeyListener = (ev: KeyboardEvent) => {
				if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Escape') {
					ev.preventDefault();
					ev.stopPropagation();
					this.pushPastParityBugCheck(bugCheck.id);
				}
			};
			document.addEventListener('keydown', this.bugCheckKeyListener, true);
		}
	}

	getActiveEngine(): 'native' {
		return 'native';
	}

	getPaintedFrames(): number {
		return this.paintedFrames;
	}

	getHostFps(): number {
		if (!this.running || this.paused) return 0;
		return this.hostFps > 0 ? this.hostFps : 60;
	}

	getWindowCompositor(): WindowCompositorLayer | null {
		return this.compositor;
	}

	playSystemSound(event: WinSoundEvent): boolean {
		if (this.destroyed || this.audioMuted) return false;
		try {
			return this.systemAudio.play(iconSlugForEdition(this.editionId), event);
		} catch {
			return false;
		}
	}

	getPersistedPrefs(): WinGuestPrefs {
		return { ...this.persistedPrefs };
	}

	updatePersistedPrefs(patch: Partial<WinGuestPrefs>): void {
		if (this.destroyed) return;
		const next: WinGuestPrefs = {
			...this.persistedPrefs,
			...patch,
		};
		if (
			(patch.wallpaperPreset !== undefined || patch.wallpaperUrl !== undefined) &&
			patch.wallpaperEditionId === undefined
		) {
			const hasCustomPreset =
				typeof next.wallpaperPreset === 'number' &&
				Number.isFinite(next.wallpaperPreset) &&
				(next.wallpaperPreset | 0) > 0;
			const hasCustomUrl = typeof next.wallpaperUrl === 'string' && next.wallpaperUrl.length > 0;
			next.wallpaperEditionId = hasCustomPreset || hasCustomUrl ? this.editionId : null;
		}
		this.persistedPrefs = next;
		this.schedulePersistPrefs();
	}

	updateDesktopIconPositions(positions: Record<string, WinGuestIconPosition>): void {
		if (this.destroyed) return;
		this.persistedPrefs = {
			...this.persistedPrefs,
			iconPositions: {
				...(this.persistedPrefs.iconPositions ?? {}),
				...positions,
			},
		};
		this.schedulePersistPrefs();
	}

	getNotepadDraft(): string | null {
		return this.persistedNotepadText;
	}

	saveNotepadDraft(text: string | null): void {
		if (this.destroyed) return;
		this.persistedNotepadText = text;
		this.schedulePersistNotepad();
	}

	verifyAgainstReplay(
		replayDoc: WindowsBootReplay,
		extraSample?: Partial<LiveSessionTraceSample>
	): NativeReplayVerificationResult {
		const activeEdition = iconSlugForEdition(this.editionId);
		const chrome = resolveWindowsEditionChrome(this.editionId);
		const sample: LiveSessionTraceSample = {
			edition: extraSample?.edition ?? activeEdition,
			taskbarHeight: extraSample?.taskbarHeight ?? chrome.taskbarHeight,
			titlebarHeight: extraSample?.titlebarHeight ?? chrome.titlebarHeight,
			hwndClasses: extraSample?.hwndClasses,
			apiCalls: extraSample?.apiCalls,
		};
		const schemaFindings = validateReplayDocument(replayDoc);
		const driftFindings = verifyLiveSessionAgainstReplay(replayDoc, sample);
		const expectedEdition = replayDoc?.edition?.id ?? 'unknown';
		if (expectedEdition !== 'unknown' && sample.edition !== expectedEdition) {
			driftFindings.unshift({
				severity: 'error',
				code: 'METRIC_DRIFT',
				edition: expectedEdition,
				detail: `Active edition drift: live="${sample.edition}" vs replay="${expectedEdition}"`,
			});
		}
		const findings = [...schemaFindings, ...driftFindings];
		const result: NativeReplayVerificationResult = {
			ok: findings.length === 0,
			edition: sample.edition,
			sample,
			schemaFindings,
			driftFindings,
			findings,
		};
		if (findings.length > 0) {
			console.warn(`[vibeos-replay] ${findings.length} drift finding(s) for ${sample.edition}:`, findings);
		}
		return result;
	}

	private hasUserActivation(): boolean {
		if (this.audioUnlocked) return true;
		if (typeof navigator === 'undefined') return false;
		const nav = navigator as { userActivation?: { hasBeenActive?: boolean } };
		return nav.userActivation?.hasBeenActive === true;
	}

	private unlockSystemAudio(): void {
		if (this.destroyed) return;
		this.audioUnlocked = true;
		if (this.audioMuted) return;
		try {
			this.systemAudio.resume();
		} catch {
			// Ignore autoplay or headless AudioContext resume errors.
		}
		if (this.startupChimePending && this.running) {
			this.startupChimePending = false;
			this.playSystemSound('startup');
		}
	}

	private clearAudioShutdownDisposeTimer(): void {
		if (this.audioShutdownDisposeTimer !== null) {
			clearTimeout(this.audioShutdownDisposeTimer);
			this.audioShutdownDisposeTimer = null;
		}
	}

	getHotResumeHandleTable(): HotResumeHandleTable | null {
		return this.hotResumeTable;
	}

	private publishHotResumeState(): void {
		const host = globalThis as unknown as VibeOsReplayGlobal;
		host.__vibeosHotResumeState = this.hotResumeTable ? this.hotResumeTable.toSummary() : null;
	}

	private async hydrateHotResumeTable(editionId: number): Promise<HotResumeHandleTable | null> {
		const seq = ++this.hotResumeHydrationSeq;
		const slug = editionSlugForVm(iconSlugForEdition(editionId)) ?? iconSlugForEdition(editionId);
		const snapshot = await loadEditionSnapshotJson(slug);
		if (this.destroyed || seq !== this.hotResumeHydrationSeq || !snapshot) {
			return null;
		}
		this.hotResumeTable = new HotResumeHandleTable(snapshot);
		this.publishHotResumeState();
		return this.hotResumeTable;
	}

	private recordHotResumeAppLaunch(appId: string): HotResumeAppAllocation | null {
		if (!this.hotResumeTable || !appId) return null;
		const alloc = this.hotResumeTable.resumeAppHandle(appId);
		this.publishHotResumeState();
		console.debug(
			`[vibeos-hot-resume] ${this.hotResumeTable.edition} app=${alloc.appId} hwnd=${alloc.hwnd} pid=${alloc.pid} tid=${alloc.tid} (${alloc.resumedFromSnapshot ? 'snapshot' : 'allocated'})`
		);
		return alloc;
	}

	private registerReplayVerifier(): void {
		const host = globalThis as unknown as VibeOsReplayGlobal;
		this.boundVerifyReplay = (replayDoc, extraSample) => this.verifyAgainstReplay(replayDoc, extraSample);
		host.__vibeosVerifyReplay = this.boundVerifyReplay;
	}

	private unregisterReplayVerifier(): void {
		const host = globalThis as unknown as VibeOsReplayGlobal;
		if (this.boundVerifyReplay && host.__vibeosVerifyReplay === this.boundVerifyReplay) {
			delete host.__vibeosVerifyReplay;
		}
		this.boundVerifyReplay = null;
		this.hotResumeHydrationSeq++;
		if (this.hotResumeTable) {
			this.hotResumeTable = null;
			delete host.__vibeosHotResumeState;
		}
	}

	private async hydrateGuestPersistence(editionId: number): Promise<void> {
		const slug = iconSlugForEdition(editionId);
		const [prefsResult, notepadResult] = await Promise.allSettled([
			this.guestStorage.loadPrefs(slug),
			this.guestStorage.loadFile(slug, GUEST_NOTEPAD_DRAFT_PATH),
		]);
		if (this.destroyed || this.editionId !== editionId) return;

		if (prefsResult.status === 'fulfilled' && prefsResult.value && typeof prefsResult.value === 'object') {
			const loaded = prefsResult.value;
			this.persistedPrefs = this.prefsDirty ? { ...loaded, ...this.persistedPrefs } : { ...loaded };
			if (!this.prefsDirty && loaded.wallpaperEditionId === editionId) {
				const savedPreset =
					typeof loaded.wallpaperPreset === 'number' && Number.isFinite(loaded.wallpaperPreset)
						? (loaded.wallpaperPreset | 0)
						: 0;
				if (savedPreset > 0 && savedPreset !== this.lastWallpaperPreset) {
					this.lastWallpaperPreset = savedPreset;
					void this.uploadWallpaperForEdition(editionId, savedPreset);
				} else if (typeof loaded.wallpaperUrl === 'string' && loaded.wallpaperUrl.length > 0) {
					this.uploadWallpaperUrl(loaded.wallpaperUrl, editionId);
				}
			}
		}

		if (notepadResult.status === 'fulfilled' && notepadResult.value instanceof Uint8Array && !this.notepadDirty) {
			this.persistedNotepadText = this.statusDecoder.decode(notepadResult.value);
		}
	}

	private schedulePersistPrefs(): void {
		this.prefsDirty = true;
		if (this.prefsPersistTimer !== null) {
			clearTimeout(this.prefsPersistTimer);
		}
		this.prefsPersistTimer = setTimeout(() => {
			this.prefsPersistTimer = null;
			void this.persistPrefsNow();
		}, GUEST_PERSIST_DEBOUNCE_MS);
		unrefTimer(this.prefsPersistTimer);
	}

	private schedulePersistNotepad(): void {
		this.notepadDirty = true;
		if (this.notepadPersistTimer !== null) {
			clearTimeout(this.notepadPersistTimer);
		}
		this.notepadPersistTimer = setTimeout(() => {
			this.notepadPersistTimer = null;
			void this.persistNotepadNow();
		}, GUEST_PERSIST_DEBOUNCE_MS);
		unrefTimer(this.notepadPersistTimer);
	}

	private persistPrefsNow(): Promise<void> {
		if (this.prefsPersistTimer !== null) {
			clearTimeout(this.prefsPersistTimer);
			this.prefsPersistTimer = null;
		}
		this.prefsDirty = false;
		const slug = iconSlugForEdition(this.editionId);
		const snapshot: WinGuestPrefs = { ...this.persistedPrefs };
		return this.guestStorage.savePrefs(slug, snapshot).catch(() => {
			// Ignore storage quota or private browsing errors so rendering is never interrupted.
		});
	}

	private persistNotepadNow(): Promise<void> {
		if (this.notepadPersistTimer !== null) {
			clearTimeout(this.notepadPersistTimer);
			this.notepadPersistTimer = null;
		}
		this.notepadDirty = false;
		const slug = iconSlugForEdition(this.editionId);
		const draft = this.persistedNotepadText;
		if (draft === null) {
			return this.guestStorage.deleteFile(slug, GUEST_NOTEPAD_DRAFT_PATH).catch(() => {});
		}
		return this.guestStorage.saveFile(slug, GUEST_NOTEPAD_DRAFT_PATH, draft).catch(() => {
			// Ignore storage quota or private browsing errors so rendering is never interrupted.
		});
	}

	private flushGuestPersistence(): void {
		if (this.prefsPersistTimer !== null || this.prefsDirty) {
			void this.persistPrefsNow();
		}
		if (this.notepadPersistTimer !== null || this.notepadDirty) {
			void this.persistNotepadNow();
		}
	}

	async start(
		screenContainer: HTMLElement,
		callbacks: VmSessionCallbacks = {},
		options?: { cold?: boolean }
	): Promise<void> {
		this.callbacks = callbacks;
		this.container = screenContainer;
		this.destroyed = false;
		activeVmSessions.set(this.vmId, this);
		vibeBoxStore.setState(this.vmId, 'running');
		callbacks.onProgress?.(`Starting ${this.config.name}...`, 0.2);

		try {
			const editionId = nativeWinEditionIdForVm(this.config);
			this.editionId = editionId;
			void ensureOsWasmModulesInitialized({ resolveUrl: assetUrl });
			void preloadExplorerWasm(undefined, assetUrl);
			this.lastWallpaperPreset = 0;
			const initialWallpaperUrl = wallpaperUrlForEdition(editionId);
			const initialWallpaperDecode = initialWallpaperUrl
				? loadWallpaperRgba(initialWallpaperUrl, this.width, this.height)
				: Promise.resolve(null);

			const mod = await loadNativeWinWasmModule();
			if (this.destroyed) return;
			const inst = await WebAssembly.instantiate(mod, {
				env: {
					vibe_host_now_ms: () => performance.now(),
					vibe_host_wall_ms: () => Date.now(),
					vibe_host_disk_read: () => -1,
				},
			});
			const exportsObj = inst.exports as unknown as Partial<NativeWinWasmExports>;
			if (typeof exportsObj.vibe_native_win_create !== 'function' || !exportsObj.memory) {
				throw new Error('vibe-native-win.wasm does not export vibe_native_win_create (rebuild with tooling/build-vibe-core-wasm.sh native-win)');
			}
			const wasm = exportsObj as NativeWinWasmExports;
			this.wasm = wasm;
			this.handle = wasm.vibe_native_win_create(editionId, this.width, this.height);
			if (!this.handle) {
				throw new Error('vibe_native_win_create returned null handle');
			}
			const startHandle = this.handle;
			this.clearWasmWallpaper();
			if (!options?.cold) {
				await this.restorePersistedNativeSnapshot();
				if (this.destroyed || this.handle !== startHandle) return;
			}
			this.width = wasm.vibe_native_win_width(this.handle) || this.width;
			this.height = wasm.vibe_native_win_height(this.handle) || this.height;

			this.attachDisplay(screenContainer);
			this.startedAt = Date.now();
			this.lastTickMs = performance.now();
			this.fpsWindowStart = this.lastTickMs;
			this.fpsWindowTicks = 0;
			this.hostFps = 60;
			this.running = true;
			this.paused = false;
			this.syncWallClock();
			this.clearAudioShutdownDisposeTimer();
			this.systemAudio.setVolume(this.audioVolume);
			this.systemAudio.setMuted(this.audioMuted);
			this.registerReplayVerifier();

			// Upload authentic edition wallpaper and real icons before painting frame 1
			// (capped at WALLPAPER_FRAME1_TIMEOUT_MS so offline boot never stalls).
			const wallpaperUpload = this.uploadWallpaperForEdition(editionId, 0, {
				paintAfterUpload: false,
				decodedPromise: initialWallpaperDecode,
			});
			const iconsUpload = this.uploadRealIcons(editionId, { paintAfterUpload: false });
			const assetsInTime = await this.awaitWithTimeout(
				Promise.all([wallpaperUpload, iconsUpload]),
				WALLPAPER_FRAME1_TIMEOUT_MS
			);
			if (this.destroyed || this.handle !== startHandle) return;

			this.paintFrame(true);
			if (!assetsInTime) {
				void wallpaperUpload.then((uploaded) => {
					if (uploaded && !this.destroyed && this.running && this.handle === startHandle) {
						this.paintFrame(false);
					}
				});
				void iconsUpload.then((uploaded) => {
					if (uploaded && !this.destroyed && this.running && this.handle === startHandle) {
						this.paintFrame(false);
					}
				});
			}

			this.uploadFontAtlas(editionId);
			this.uploadMonoFontAtlas(editionId);
			this.uploadMsstylesParts(editionId);
			void this.hydrateGuestPersistence(editionId);
			void this.hydrateHotResumeTable(editionId);
			this.callbacks.onScreenSize?.(this.width, this.height, true);
			this.scheduleLoop();
			callbacks.onProgress?.('Running', 1);
			if (this.hasUserActivation()) {
				this.startupChimePending = false;
				this.playSystemSound('startup');
			} else {
				this.startupChimePending = true;
			}
			callbacks.onReady?.();
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			this.running = false;
			this.startupChimePending = false;
			this.playSystemSound('critical');
			vibeBoxStore.setState(this.vmId, 'aborted');
			this.callbacks.onError?.(`vibeDOS Native (WASM) failed to start: ${msg}`);
		}
	}

	private scheduleLoop(): void {
		if (this.rafId || this.destroyed) return;
		this.rafId = requestAnimationFrame((now) => {
			this.rafId = 0;
			if (this.destroyed || !this.running) return;
			if (!this.paused && this.wasm && this.handle) {
				const dt = Math.max(0, Math.min(100, now - this.lastTickMs));
				this.lastTickMs = now;
				this.fpsWindowTicks++;
				const span = now - this.fpsWindowStart;
				if (span >= 500) {
					this.hostFps = Math.max(1, (this.fpsWindowTicks * 1000) / span);
					this.fpsWindowStart = now;
					this.fpsWindowTicks = 0;
				}
				if (this.trackedElectronWindows.size > 0) {
					this.syncTrackedElectronWindows();
				}
				if (this.wasm.vibe_native_win_tick(this.handle, dt) !== 0) {
					this.paintFrame(false);
				}
				this.pollExeCoExecEvents();
			}
			this.scheduleLoop();
		});
	}

	private schedulePaint(): void {
		if (this.paintRafId || this.destroyed || !this.running) return;
		if (typeof requestAnimationFrame !== 'function') {
			this.paintFrame(false);
			return;
		}
		this.paintRafId = requestAnimationFrame(() => {
			this.paintRafId = 0;
			if (!this.destroyed && this.running) {
				this.paintFrame(false);
			}
		});
	}

	private paintFrame(force: boolean, notifySize = true): void {
		if (this.paintRafId) {
			cancelAnimationFrame(this.paintRafId);
			this.paintRafId = 0;
		}
		const wasm = this.wasm;
		const canvas = this.canvas;
		const ctx = this.ctx;
		if (!wasm || !this.handle || !canvas || !ctx) return;
		const w = wasm.vibe_native_win_width(this.handle);
		const h = wasm.vibe_native_win_height(this.handle);
		if (w <= 0 || h <= 0) return;
		const sizeChanged = canvas.width !== w || canvas.height !== h || this.width !== w || this.height !== h;
		if (force || sizeChanged) {
			this.width = w;
			this.height = h;
			canvas.width = w;
			canvas.height = h;
			if (notifySize) this.callbacks.onScreenSize?.(w, h, true);
		}
		const ptr = wasm.vibe_native_win_render(this.handle);
		if (!ptr) return;
		const bytes = w * h * 4;
		const srcU8 = new Uint8ClampedArray(wasm.memory.buffer, ptr, bytes);
		let fullUpload = force || sizeChanged;
		if (!this.cachedImageData || this.cachedImageW !== w || this.cachedImageH !== h) {
			const buf = new Uint8ClampedArray(bytes);
			this.cachedImageData =
				typeof ImageData === 'function'
					? new ImageData(buf, w, h)
					: ctx.createImageData(w, h);
			this.cachedImageW = w;
			this.cachedImageH = h;
			fullUpload = true;
		}
		if (fullUpload) {
			this.cachedImageData.data.set(srcU8);
			ctx.putImageData(this.cachedImageData, 0, 0);
		} else {
			const dstBuf = this.cachedImageData.data.buffer;
			const srcOff = srcU8.byteOffset;
			const dstOff = this.cachedImageData.data.byteOffset;
			const canF64 = (w & 1) === 0 && (srcOff & 7) === 0 && (dstOff & 7) === 0;
			let minX = w;
			let maxX = -1;
			let minY = h;
			let maxY = -1;
			if (canF64) {
				// Float64Array avoids BigInt boxing in V8 while comparing 2 pixels per step.
				// NaN !== NaN safely treats any NaN bit pattern as dirty.
				const w64 = w >>> 1;
				const src64 = new Float64Array(wasm.memory.buffer, srcOff, (w * h) >>> 1);
				const dst64 = new Float64Array(dstBuf, dstOff, (w * h) >>> 1);
				const src32 = new Uint32Array(wasm.memory.buffer, srcOff, w * h);
				const dst32 = new Uint32Array(dstBuf, dstOff, w * h);
				for (let y = 0; y < h; y++) {
					const r64 = y * w64;
					let qx = 0;
					while (qx < w64 && src64[r64 + qx] === dst64[r64 + qx]) qx++;
					if (qx === w64) continue;
					let rqx = w64 - 1;
					while (rqx > qx && src64[r64 + rqx] === dst64[r64 + rqx]) rqx--;
					const r32 = y * w;
					let x = qx << 1;
					if (src32[r32 + x] === dst32[r32 + x]) x++;
					let rx = (rqx << 1) + 1;
					if (rx > x && src32[r32 + rx] === dst32[r32 + rx]) rx--;
					dst64.set(src64.subarray(r64 + qx, r64 + rqx + 1), r64 + qx);
					if (x < minX) minX = x;
					if (rx > maxX) maxX = rx;
					if (y < minY) minY = y;
					maxY = y;
				}
			} else {
				const src32 = new Uint32Array(wasm.memory.buffer, srcOff, w * h);
				const dst32 = new Uint32Array(dstBuf, dstOff, w * h);
				for (let y = 0; y < h; y++) {
					const r32 = y * w;
					let x = 0;
					while (x < w && src32[r32 + x] === dst32[r32 + x]) x++;
					if (x === w) continue;
					let rx = w - 1;
					while (rx > x && src32[r32 + rx] === dst32[r32 + rx]) rx--;
					dst32.set(src32.subarray(r32 + x, r32 + rx + 1), r32 + x);
					if (x < minX) minX = x;
					if (rx > maxX) maxX = rx;
					if (y < minY) minY = y;
					maxY = y;
				}
			}
			if (maxY < minY || maxX < minX) {
				// Clean frame: skip putImageData completely.
				return;
			}
			ctx.putImageData(this.cachedImageData, 0, 0, minX, minY, maxX - minX + 1, maxY - minY + 1);
		}
		if (this.compositor && (this.trackedElectronWindows.size > 0 || this.compositor.isCompositingActive())) {
			this.syncCompositorState();
			if (this.compositor.isCompositingActive()) {
				this.compositor.compositeFrame({ data: this.cachedImageData.data, width: w, height: h });
			}
		}
		this.paintedFrames++;
		if (force || sizeChanged) {
			this.updateCursorScale();
			this.compositor?.updateLayout();
		}
	}

	private uploadFontAtlas(editionId: number): void {
		const wasm = this.wasm;
		const handle = this.handle;
		if (!wasm || !handle) return;
		const hasLegacy = typeof wasm.vibe_native_win_set_font_atlas_rgba === 'function';
		const hasVariant = typeof wasm.vibe_native_win_set_font_atlas_variant_rgba === 'function';
		if (!hasLegacy && !hasVariant) return;

		const uploadAtlas = (
			atlas: RasterizedFontAtlas,
			apply: (rgbaPtr: number, widthsPtr: number) => void
		): boolean => {
			if (atlas.rgba.byteLength === 0 || atlas.widths.byteLength !== 95) return false;
			const rgbaLen = atlas.rgba.byteLength;
			const widthsLen = atlas.widths.byteLength;
			const rgbaPtr = wasm.vibe_alloc(rgbaLen);
			if (!rgbaPtr) return false;
			const widthsPtr = wasm.vibe_alloc(widthsLen);
			if (!widthsPtr) {
				try {
					wasm.vibe_free(rgbaPtr, rgbaLen);
				} catch {
					// Ignore free errors if WASM instance was torn down.
				}
				return false;
			}
			try {
				new Uint8Array(wasm.memory.buffer, rgbaPtr, rgbaLen).set(atlas.rgba);
				new Uint8Array(wasm.memory.buffer, widthsPtr, widthsLen).set(atlas.widths);
				apply(rgbaPtr, widthsPtr);
				return true;
			} catch {
				// Ignore font atlas upload failures if WASM memory was torn down.
				return false;
			} finally {
				try {
					wasm.vibe_free(widthsPtr, widthsLen);
					wasm.vibe_free(rgbaPtr, rgbaLen);
				} catch {
					// Ignore free errors if WASM instance was torn down.
				}
			}
		};

		const variants = hasVariant
			? [
					FONT_ATLAS_VARIANT_REGULAR,
					FONT_ATLAS_VARIANT_BOLD,
					FONT_ATLAS_VARIANT_SMALL,
					FONT_ATLAS_VARIANT_LARGE,
				]
			: [FONT_ATLAS_VARIANT_REGULAR];

		void Promise.all(variants.map((variant) => getOrBuildFontAtlas(editionId, variant))).then((atlases) => {
			if (this.destroyed || this.wasm !== wasm || this.handle !== handle) return;
			const setFontAtlas = wasm.vibe_native_win_set_font_atlas_rgba;
			const setFontAtlasVariant = wasm.vibe_native_win_set_font_atlas_variant_rgba;
			let uploadedAny = false;
			for (let idx = 0; idx < variants.length; idx++) {
				const variant = variants[idx]!;
				const atlas = atlases[idx];
				if (!atlas) continue;
				const ok = uploadAtlas(atlas, (rgbaPtr, widthsPtr) => {
					if (variant === FONT_ATLAS_VARIANT_REGULAR && typeof setFontAtlas === 'function') {
						setFontAtlas(handle, rgbaPtr, atlas.atlasW, atlas.atlasH, widthsPtr);
					}
					if (typeof setFontAtlasVariant === 'function') {
						setFontAtlasVariant(handle, variant, rgbaPtr, atlas.atlasW, atlas.atlasH, widthsPtr);
					}
				});
				if (ok) uploadedAny = true;
			}
			if (uploadedAny && this.running) this.paintFrame(false);
		});
	}

	private uploadMonoFontAtlas(editionId: number): void {
		const wasm = this.wasm;
		const handle = this.handle;
		if (!wasm || !handle || typeof wasm.vibe_native_win_set_mono_font_atlas_rgba !== 'function') return;
		void getOrBuildMonoFontAtlas(editionId).then((atlas) => {
			if (!atlas || this.destroyed || this.wasm !== wasm || this.handle !== handle) return;
			const setMonoAtlas = wasm.vibe_native_win_set_mono_font_atlas_rgba;
			if (typeof setMonoAtlas !== 'function') return;
			const rgbaLen = atlas.rgba.byteLength;
			if (rgbaLen === 0 || atlas.cellW <= 0) return;
			const rgbaPtr = wasm.vibe_alloc(rgbaLen);
			if (!rgbaPtr) return;
			try {
				new Uint8Array(wasm.memory.buffer, rgbaPtr, rgbaLen).set(atlas.rgba);
				setMonoAtlas(handle, rgbaPtr, atlas.atlasW, atlas.atlasH, atlas.cellW);
				if (this.running) this.paintFrame(false);
			} catch {
				// Ignore mono font atlas upload failures if WASM memory was torn down.
			} finally {
				try {
					wasm.vibe_free(rgbaPtr, rgbaLen);
				} catch {
					// Ignore free errors if WASM instance was torn down.
				}
			}
		});
	}

	private clearWasmWallpaper(): void {
		this.activeWallpaperUrl = null;
		this.activeWallpaperImage = null;
		const wasm = this.wasm;
		const handle = this.handle;
		if (!wasm || !handle) return;
		try {
			if (typeof wasm.vibe_native_win_clear_wallpaper === 'function') {
				wasm.vibe_native_win_clear_wallpaper(handle);
			} else if (typeof wasm.vibe_native_win_set_wallpaper_rgba === 'function') {
				wasm.vibe_native_win_set_wallpaper_rgba(handle, 0, 0, 0);
			}
		} catch {
			// Ignore clear errors if the WASM build does not support clearing custom wallpapers.
		}
	}

	private uploadWallpaperRgbaToWasm(decoded: DecodedRgbaImage): boolean {
		const wasm = this.wasm;
		const handle = this.handle;
		if (!wasm || !handle || typeof wasm.vibe_native_win_set_wallpaper_rgba !== 'function') return false;
		const setWallpaper = wasm.vibe_native_win_set_wallpaper_rgba;
		const len = decoded.rgba.byteLength;
		if (len === 0) return false;
		const ptr = wasm.vibe_alloc(len);
		if (!ptr) return false;
		try {
			new Uint8Array(wasm.memory.buffer, ptr, len).set(decoded.rgba);
			setWallpaper(handle, ptr, decoded.width, decoded.height);
			return true;
		} catch {
			// Ignore wallpaper upload failures if WASM memory was torn down.
			return false;
		} finally {
			try {
				wasm.vibe_free(ptr, len);
			} catch {
				// Ignore free errors if WASM instance was torn down.
			}
		}
	}

	private reuploadActiveWallpaperOnResize(targetW: number, targetH: number): void {
		if (this.destroyed || !this.wasm || !this.handle) return;
		if (this.activeWallpaperImage) {
			this.uploadWallpaperRgbaToWasm(this.activeWallpaperImage);
		}
		const url = this.activeWallpaperUrl;
		if (!url) return;
		if (
			this.activeWallpaperImage &&
			targetW <= this.activeWallpaperImage.width &&
			targetH <= this.activeWallpaperImage.height
		) {
			return;
		}
		const wasm = this.wasm;
		const handle = this.handle;
		const expectedEditionId = this.editionId;
		const seq = ++this.wallpaperUploadSeq;
		void loadWallpaperRgba(url, targetW, targetH).then((decoded) => {
			if (
				!decoded ||
				this.destroyed ||
				this.wasm !== wasm ||
				this.handle !== handle ||
				this.editionId !== expectedEditionId ||
				this.wallpaperUploadSeq !== seq ||
				this.activeWallpaperUrl !== url
			) {
				return;
			}
			if (this.uploadWallpaperRgbaToWasm(decoded)) {
				this.activeWallpaperImage = decoded;
				if (this.running) this.paintFrame(false);
			}
		});
	}

	private awaitWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
		return new Promise<T | null>((resolve) => {
			let settled = false;
			const timer = setTimeout(() => {
				if (settled) return;
				settled = true;
				resolve(null);
			}, timeoutMs);
			unrefTimer(timer);
			promise.then(
				(value) => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					resolve(value);
				},
				() => {
					if (settled) return;
					settled = true;
					clearTimeout(timer);
					resolve(null);
				}
			);
		});
	}

	private async uploadWallpaperForEdition(
		editionId: number,
		presetId = 0,
		options?: {
			paintAfterUpload?: boolean;
			decodedPromise?: Promise<DecodedRgbaImage | null>;
		}
	): Promise<boolean> {
		const wasm = this.wasm;
		const handle = this.handle;
		if (!wasm || !handle || typeof wasm.vibe_native_win_set_wallpaper_rgba !== 'function') return false;
		const seq = ++this.wallpaperUploadSeq;
		const url = wallpaperUrlForPreset(presetId, editionId);
		if (!url) {
			this.clearWasmWallpaper();
			return false;
		}
		const decoded = await (options?.decodedPromise ?? loadWallpaperRgba(url, this.width, this.height));
		if (
			!decoded ||
			this.destroyed ||
			this.wasm !== wasm ||
			this.handle !== handle ||
			this.editionId !== editionId ||
			this.lastWallpaperPreset !== presetId ||
			this.wallpaperUploadSeq !== seq
		) {
			return false;
		}
		if (!this.uploadWallpaperRgbaToWasm(decoded)) return false;
		this.activeWallpaperUrl = url;
		this.activeWallpaperImage = decoded;
		if (options?.paintAfterUpload !== false && this.running) {
			this.paintFrame(false);
		}
		return true;
	}

	private uploadWallpaperUrl(url: string, expectedEditionId: number): void {
		const wasm = this.wasm;
		const handle = this.handle;
		if (!wasm || !handle || typeof wasm.vibe_native_win_set_wallpaper_rgba !== 'function') return;
		const seq = ++this.wallpaperUploadSeq;
		void loadWallpaperRgba(url, this.width, this.height).then((decoded) => {
			if (
				!decoded ||
				this.destroyed ||
				this.wasm !== wasm ||
				this.handle !== handle ||
				this.editionId !== expectedEditionId ||
				this.wallpaperUploadSeq !== seq
			) {
				return;
			}
			if (this.uploadWallpaperRgbaToWasm(decoded)) {
				this.activeWallpaperUrl = url;
				this.activeWallpaperImage = decoded;
				if (this.running) this.paintFrame(false);
			}
		});
	}

	private syncWallpaperPreset(): void {
		const wasm = this.wasm;
		if (!wasm || !this.handle || typeof wasm.vibe_native_win_wallpaper_preset !== 'function') return;
		const nextPreset = wasm.vibe_native_win_wallpaper_preset(this.handle) | 0;
		if (nextPreset === this.lastWallpaperPreset) return;
		this.lastWallpaperPreset = nextPreset;
		void this.uploadWallpaperForEdition(this.editionId, nextPreset);
		this.persistedPrefs = {
			...this.persistedPrefs,
			wallpaperPreset: nextPreset,
			wallpaperEditionId: nextPreset > 0 ? this.editionId : null,
		};
		this.schedulePersistPrefs();
	}

	private syncWasmVolume(): void {
		const wasm = this.wasm;
		if (!wasm || !this.handle) return;
		if (typeof wasm.vibe_native_win_volume === 'function') {
			const raw = wasm.vibe_native_win_volume(this.handle);
			if (Number.isFinite(raw) && raw !== this.lastWasmVolume) {
				this.lastWasmVolume = raw;
				const level = raw > 1 ? Math.min(1, raw / 100) : Math.max(0, raw);
				this.setSystemAudioVolume(level);
			}
		}
		if (typeof wasm.vibe_native_win_muted === 'function') {
			const muted = wasm.vibe_native_win_muted(this.handle) !== 0;
			if (muted !== this.lastWasmMuted) {
				this.lastWasmMuted = muted;
				this.setAudioMuted(muted);
			}
		}
	}

	private pollHostLaunch(): void {
		// Drain and discard any legacy host-launch queue bytes from older WASM binaries;
		// all applications run as in-guest Win32 windows inside the emulator framebuffer.
		const wasm = this.wasm;
		if (!wasm || !this.handle || typeof wasm.vibe_native_win_take_host_launch !== 'function') return;
		const maxLen = 128;
		const ptr = wasm.vibe_alloc(maxLen);
		if (!ptr) return;
		try {
			wasm.vibe_native_win_take_host_launch(this.handle, ptr, maxLen);
		} catch {
			// Ignore drain errors if WASM instance was torn down.
		} finally {
			try {
				wasm.vibe_free(ptr, maxLen);
			} catch {
				// Ignore free errors if WASM instance was torn down.
			}
		}
	}

	private pushExeSurface(winId: number, rgba: Uint8Array, width: number, height: number): void {
		const wasm = this.wasm;
		const handle = this.handle;
		if (
			this.destroyed ||
			!wasm ||
			!handle ||
			typeof wasm.vibe_native_win_set_exe_surface !== 'function' ||
			typeof wasm.vibe_alloc !== 'function'
		) {
			return;
		}
		if (width <= 0 || height <= 0) return;
		const normalized = normalizeExeFrameRgba(rgba, width, height);
		if (!normalized) return;
		const byteLen = width * height * 4;
		const ptr = wasm.vibe_alloc(byteLen);
		if (!ptr) return;
		try {
			new Uint8Array(wasm.memory.buffer, ptr, byteLen).set(normalized);
			wasm.vibe_native_win_set_exe_surface(handle, winId, ptr, width, height);
			if (this.running) {
				this.schedulePaint();
			} else {
				this.paintFrame(false);
			}
		} catch {
			// Ignore surface upload errors if WASM memory was torn down.
		} finally {
			try {
				wasm.vibe_free(ptr, byteLen);
			} catch {
				// Ignore free errors if WASM instance was torn down.
			}
		}
	}

	private clearExeSurface(winId: number): void {
		const wasm = this.wasm;
		const handle = this.handle;
		if (this.destroyed || !wasm || !handle || typeof wasm.vibe_native_win_clear_exe_surface !== 'function') {
			return;
		}
		try {
			wasm.vibe_native_win_clear_exe_surface(handle, winId);
			if (this.running) {
				this.schedulePaint();
			}
		} catch {
			// Ignore surface clear errors if WASM instance was torn down.
		}
	}

	private pollExeCoExecEvents(): void {
		const wasm = this.wasm;
		const handle = this.handle;
		if (
			this.destroyed ||
			!wasm ||
			!handle ||
			typeof wasm.vibe_native_win_poll_exe_events !== 'function' ||
			typeof wasm.vibe_alloc !== 'function'
		) {
			return;
		}
		const maxLen = 32768;
		const ptr = wasm.vibe_alloc(maxLen);
		if (!ptr) return;
		let eventsJson = '';
		try {
			const n = wasm.vibe_native_win_poll_exe_events(handle, ptr, maxLen) | 0;
			if (n > 0) {
				const bytes = new Uint8Array(wasm.memory.buffer, ptr, Math.min(n, maxLen));
				eventsJson = this.statusDecoder.decode(bytes);
			}
		} catch {
			eventsJson = '';
		} finally {
			try {
				wasm.vibe_free(ptr, maxLen);
			} catch {
				// Ignore free errors if WASM instance was torn down.
			}
		}
		if (eventsJson) {
			this.exeCoExecutor.pollAndProcess(eventsJson);
		}
	}

	resolveAppRoute(exeName: string): XpAppRoute {
		return resolveXpAppRoute(exeName);
	}

	attachComWebViewHost(host: WebViewComHostBridge, owned = false): void {
		if (this.comWebViewHost && this.comWebViewHostOwned && this.comWebViewHost instanceof ComWebViewDomHost) {
			this.comWebViewHost.dispose();
		}
		this.comWebViewRegistry?.disposeAll();
		this.comWebViewHost = host;
		this.comWebViewHostOwned = owned;
		const nativeComHost: InprocServerHost = {
			mem: null as unknown as GuestMemory,
			queryString: () => null,
			expandEnv: (text: string) => text,
			loadLibrary: async () => 0,
			realProcAddress: () => 0,
			invokeStdcall: async () => 0,
		};
		this.comActivator = new InprocServerActivator(nativeComHost);
		this.comWebViewRegistry = registerWebViewComShims(this.comActivator, host);
	}

	getComWebViewHost(): WebViewComHostBridge | null {
		return this.comWebViewHost;
	}

	getComWebViewRegistry(): WebViewComRegistry | null {
		return this.comWebViewRegistry;
	}

	getMountedWebViews(): ReadonlyArray<{
		viewId: number;
		exe: string;
		kind: 'webbrowser2' | 'webview2' | 'supermium';
		url: string;
		proxiedUrl: string;
		rect: ComClientRect;
	}> {
		return [...this.mountedWebViews.values()];
	}

	closeComWebView(viewId: number): void {
		if (!this.mountedWebViews.delete(viewId)) return;
		this.comWebViewHost?.onClose?.(viewId);
	}

	closeAllComWebViews(): void {
		for (const viewId of [...this.mountedWebViews.keys()]) {
			this.closeComWebView(viewId);
		}
	}

	mountComWebViewForApp(
		exeName: string,
		opts?: { url?: string; hwnd?: number; rect?: ComClientRect }
	): {
		viewId: number;
		exe: string;
		kind: 'webbrowser2' | 'webview2' | 'supermium';
		url: string;
		proxiedUrl: string;
		rect: ComClientRect;
	} | null {
		const route = resolveXpAppRoute(exeName);
		if (route.mode !== 'wasm') return null;

		let kind: 'webbrowser2' | 'webview2' | 'supermium' | null = null;
		let defaultUrl = 'https://www.google.com/';
		switch (route.exe) {
			case 'iexplore.exe':
				kind = 'webbrowser2';
				defaultUrl = 'https://www.google.com/';
				break;
			case 'claude.exe':
				kind = 'webview2';
				defaultUrl = 'https://claude.ai/';
				break;
			case 'antigravity.exe':
				kind = 'webview2';
				defaultUrl = 'https://antigravity.google/';
				break;
			case 'vscode.exe':
			case 'code.exe':
				kind = 'webview2';
				defaultUrl = 'https://vscode.dev/';
				break;
			case 'supermium.exe':
				kind = 'supermium';
				defaultUrl = 'https://www.google.com/';
				break;
			default:
				return null;
		}

		if (!this.comWebViewHost) return null;
		const viewId = this.nextComWebViewId++;
		const hwnd = opts?.hwnd ?? (0x0002_0000 | (viewId & 0xffff));
		const rect: ComClientRect = opts?.rect
			? { ...opts.rect }
			: {
					x: 64,
					y: 54,
					width: Math.max(320, this.width - 128),
					height: Math.max(240, this.height - 134),
				};
		const url = opts?.url?.trim() || defaultUrl;
		const proxiedUrl = encodeStompProxyUrl(url);
		const navOpts = isRobloxOriginUrl(url)
			? { cookieOrigin: ROBLOX_BASE_URL, stompOrigin: ROBLOX_STOMP_ORIGIN }
			: undefined;
		this.comWebViewHost.onCreate?.(viewId, kind, hwnd, rect);
		this.comWebViewHost.onNavigate?.(viewId, url, proxiedUrl, navOpts);
		const record = { viewId, exe: route.exe, kind, url, proxiedUrl, rect };
		this.mountedWebViews.set(viewId, record);
		return record;
	}

	private launchNativeCommandSync(cmd: string): number {
		if (!this.wasm || !this.handle || !cmd) return -1;
		const appRoute = resolveXpAppRoute(cmd);
		const encoded = new TextEncoder().encode(cmd);
		if (encoded.length === 0) return -1;
		const ptr = this.wasm.vibe_alloc(encoded.length);
		if (!ptr) return -1;
		try {
			new Uint8Array(this.wasm.memory.buffer, ptr, encoded.length).set(encoded);
			const pid = this.wasm.vibe_native_win_launch(this.handle, ptr, encoded.length);
			if (pid >= 0) {
				this.recordHotResumeAppLaunch(cmd);
				if (appRoute.mode === 'wasm') {
					this.mountComWebViewForApp(cmd, { hwnd: pid > 0 ? pid : undefined });
				}
			}
			this.paintFrame(false);
			if (appRoute.mode === 'emulate') {
				this.pollExeCoExecEvents();
			}
			this.playSystemSound(pid >= 0 ? 'menuPopup' : 'exclamation');
			return pid;
		} catch {
			this.playSystemSound('critical');
			return -1;
		} finally {
			try {
				this.wasm.vibe_free(ptr, encoded.length);
			} catch {
				// Ignore free errors if WASM instance was torn down.
			}
		}
	}

	private launchHostBridgeApp(appId: string): boolean {
		const resolved = resolveCatalogHostLaunchId(
			appId,
			this.cachedBundleIndex,
			this.cachedAppIconManifest
		);
		if (!resolved) return false;
		// Always launch inside the guest WASM desktop, never outside in ElectronWindowsHost or host UI.
		return this.launchNativeCommandSync(resolved) >= 0;
	}

	private registerElectronWindow(handle: ElectronWindowsHandle): void {
		const alreadyTracked = this.trackedElectronWindows.has(handle.id);
		this.trackedElectronWindows.set(handle.id, handle);
		if (!this.compositor) return;
		this.compositor.registerIframe({
			id: handle.id,
			element: handle.element,
			bounds: handle.getBounds(),
			minimized: handle.isMinimized(),
			visible: !handle.isMinimized(),
		});
		if (!alreadyTracked && this.running) {
			this.paintFrame(false);
		}
	}

	private syncTrackedElectronWindows(): void {
		const compositor = this.compositor;
		if (!compositor) return;
		for (const handle of ElectronWindowsHost.getHandles(this.container)) {
			if (!this.trackedElectronWindows.has(handle.id)) {
				this.registerElectronWindow(handle);
			}
		}
		if (this.trackedElectronWindows.size === 0) return;
		for (const [id, handle] of [...this.trackedElectronWindows.entries()]) {
			const connected =
				typeof handle.element.isConnected === 'boolean'
					? handle.element.isConnected
					: Boolean(handle.element.parentNode);
			if (!connected) {
				this.trackedElectronWindows.delete(id);
				compositor.unregisterIframe(id);
				continue;
			}
			compositor.updateIframe(id, {
				bounds: handle.getBounds(),
				minimized: handle.isMinimized(),
				visible: !handle.isMinimized(),
			});
		}
	}

	private syncCompositorState(): void {
		const compositor = this.compositor;
		if (!compositor) return;
		this.syncTrackedElectronWindows();
		if (!compositor.isCompositingActive()) return;

		const wasm = this.wasm;
		if (!wasm || !this.handle) return;
		if (
			typeof wasm.vibe_native_win_status_json !== 'function' ||
			typeof wasm.vibe_native_win_status_ptr !== 'function'
		) {
			return;
		}
		try {
			const len = wasm.vibe_native_win_status_json(this.handle) | 0;
			if (len <= 0) return;
			const ptr = wasm.vibe_native_win_status_ptr(this.handle) >>> 0;
			if (!ptr) return;
			const bytes = new Uint8Array(wasm.memory.buffer, ptr, len);
			const parsed = JSON.parse(this.statusDecoder.decode(bytes)) as {
				startOpen?: boolean;
				searchOpen?: boolean;
				startAllPrograms?: boolean;
				contextMenuOpen?: boolean;
				trayFlyout?: string;
				volumeLevel?: number;
				volumeMuted?: boolean;
				popupRects?: Array<{ x: number; y: number; width: number; height: number }>;
				windows?: Array<{
					id: number | string;
					app?: string;
					title?: string;
					x: number;
					y: number;
					width: number;
					height: number;
					minimized?: boolean;
					maximized?: boolean;
				}>;
			};
			const nativeWins: NativeWindowDescriptor[] = Array.isArray(parsed.windows)
				? parsed.windows.map((w) => ({
						id: String(w.id),
						app: w.app,
						title: w.title,
						bounds: { x: w.x, y: w.y, width: w.width, height: w.height },
						minimized: Boolean(w.minimized),
						maximized: Boolean(w.maximized),
						visible: !w.minimized,
					}))
				: [];
			const metrics = resolveWindowsEditionChrome(this.editionId);
			const startOpen = Boolean(parsed.startOpen);
			const contextMenuOpen = Boolean(parsed.contextMenuOpen);
			const trayFlyout = parsed.trayFlyout ?? 'none';
			const shellState: ShellOverlayState = {
				taskbarHeight: metrics.taskbarHeight,
				startOpen,
				searchOpen: Boolean(parsed.searchOpen),
				startAllPrograms: Boolean(parsed.startAllPrograms),
				contextMenuOpen,
				trayFlyout,
				popupRects: Array.isArray(parsed.popupRects) ? parsed.popupRects : undefined,
			};
			if ((startOpen && !this.lastStartOpen) || (contextMenuOpen && !this.lastContextMenuOpen)) {
				this.playSystemSound('menuPopup');
			}
			if (trayFlyout !== 'none' && trayFlyout !== this.lastTrayFlyout) {
				this.playSystemSound('notify');
			}
			if (typeof parsed.volumeLevel === 'number' && Number.isFinite(parsed.volumeLevel) && parsed.volumeLevel !== this.lastWasmVolume) {
				this.lastWasmVolume = parsed.volumeLevel;
				const level = parsed.volumeLevel > 1 ? Math.min(1, parsed.volumeLevel / 100) : Math.max(0, parsed.volumeLevel);
				this.setSystemAudioVolume(level);
			}
			if (typeof parsed.volumeMuted === 'boolean' && parsed.volumeMuted !== this.lastWasmMuted) {
				this.lastWasmMuted = parsed.volumeMuted;
				this.setAudioMuted(parsed.volumeMuted);
			}
			this.lastStartOpen = startOpen;
			this.lastContextMenuOpen = contextMenuOpen;
			this.lastTrayFlyout = trayFlyout;
			compositor.syncNativeWindows(nativeWins);
			compositor.syncShellOverlay(shellState);
		} catch {
			// Ignore transient JSON parse or WASM memory read failures during teardown.
		}
	}

	private syncWallClock(): void {
		const wasm = this.wasm;
		if (!wasm || !this.handle || typeof wasm.vibe_native_win_set_clock !== 'function') return;
		const now = new Date();
		wasm.vibe_native_win_set_clock(
			this.handle,
			now.getFullYear(),
			now.getMonth() + 1,
			now.getDate(),
			now.getHours(),
			now.getMinutes()
		);
	}

	private async uploadRealIcons(
		editionId: number,
		options?: { paintAfterUpload?: boolean }
	): Promise<boolean> {
		const wasm = this.wasm;
		const handle = this.handle;
		if (!wasm || !handle || typeof wasm.vibe_native_win_set_icon_rgba !== 'function') return false;
		void loadEditionIconManifest(editionId);
		void loadCplIconManifest(editionId);
		void loadAppIconManifest().then((m) => {
			if (!this.destroyed) this.cachedAppIconManifest = m;
		});
		void loadAppBundleIndex().then((idx) => {
			if (!this.destroyed) this.cachedBundleIndex = idx;
		});
		const specs = iconSpecsForEdition(editionId);
		const results = await Promise.allSettled(
			specs.map(async (spec) => {
				const decoded = await loadFirstIconRgba(spec.urls, spec.maxW ?? 48, spec.maxH ?? 48);
				if (!decoded || this.destroyed || this.wasm !== wasm || this.handle !== handle) return false;
				const setIcon = wasm.vibe_native_win_set_icon_rgba;
				if (typeof setIcon !== 'function') return false;
				const len = decoded.rgba.byteLength;
				if (len === 0) return false;
				const ptr = wasm.vibe_alloc(len);
				if (!ptr) return false;
				try {
					new Uint8Array(wasm.memory.buffer, ptr, len).set(decoded.rgba);
					setIcon(handle, spec.iconId, ptr, decoded.width, decoded.height);
					return true;
				} catch {
					return false;
				} finally {
					try {
						wasm.vibe_free(ptr, len);
					} catch {
						// Ignore free errors if WASM instance was torn down.
					}
				}
			})
		);
		if (this.destroyed || this.wasm !== wasm || this.handle !== handle || !this.running) return false;
		const uploaded = results.some((r) => r.status === 'fulfilled' && r.value);
		if (uploaded && options?.paintAfterUpload !== false) {
			this.paintFrame(false);
		}
		return uploaded;
	}

	private uploadMsstylesParts(editionId: number): void {
		const wasm = this.wasm;
		const handle = this.handle;
		if (!wasm || !handle || typeof wasm.vibe_native_win_set_msstyles_part_rgba !== 'function') return;
		void loadMsstylesManifest().then((manifest) => {
			if (!manifest || this.destroyed || this.wasm !== wasm || this.handle !== handle) return;
			const specs = msstylesPartSpecsForEdition(editionId, manifest);
			if (specs.length === 0) return;
			void Promise.allSettled(
				specs.map(async (spec) => {
					const decoded = await loadMsstylesPartRgba(spec.url, spec.width, spec.height);
					if (!decoded || this.destroyed || this.wasm !== wasm || this.handle !== handle) return false;
					const setPart = wasm.vibe_native_win_set_msstyles_part_rgba;
					if (typeof setPart !== 'function') return false;
					const len = decoded.rgba.byteLength;
					if (len === 0) return false;
					const ptr = wasm.vibe_alloc(len);
					if (!ptr) return false;
					try {
						new Uint8Array(wasm.memory.buffer, ptr, len).set(decoded.rgba);
						const [ml, mr, mt, mb] = spec.sizingMargins;
						setPart(handle, spec.partId, ptr, decoded.width, decoded.height, ml, mr, mt, mb);
						return true;
					} catch {
						return false;
					} finally {
						try {
							wasm.vibe_free(ptr, len);
						} catch {
							// Ignore free errors if WASM instance was torn down.
						}
					}
				})
			).then((results) => {
				if (this.destroyed || this.wasm !== wasm || this.handle !== handle || !this.running) return;
				const uploaded = results.some((r) => r.status === 'fulfilled' && r.value);
				if (uploaded) this.paintFrame(false);
			});
		});
	}

	private updateCursorScale(): void {
		const canvas = this.canvas;
		if (!canvas || this.width <= 0 || this.height <= 0) return;
		const rect = typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
		if (!rect || rect.width <= 0 || rect.height <= 0) {
			this.cursor.setScale(1);
			return;
		}
		const fit = typeof canvas.closest === 'function' && canvas.closest('.vibebox-stretch') ? 'fill' : 'contain';
		const painted = computePaintedVideoRect(rect, this.width, this.height, fit);
		const scale = Math.min(painted.width / this.width, painted.height / this.height);
		this.cursor.setScale(Math.max(1, Number.isFinite(scale) && scale > 0 ? scale : 1));
	}

	private syncWasmCursor(): void {
		const wasm = this.wasm;
		if (!wasm || !this.handle || typeof wasm.vibe_native_win_cursor_name !== 'function') return;
		const raw = wasm.vibe_native_win_cursor_name(this.handle);
		const CURSOR_CODES = ['arrow', 'ibeam', 'hand', 'sizewe', 'sizens', 'sizenwse', 'sizenesw', 'wait'] as const;
		let name: string | null = null;
		if (typeof raw === 'string') {
			name = raw;
		} else if (typeof raw === 'number' && raw >= 0 && raw < CURSOR_CODES.length) {
			name = CURSOR_CODES[raw];
		} else if (typeof raw === 'number' && raw >= 16 && wasm.memory) {
			const buf = new Uint8Array(wasm.memory.buffer);
			if (raw < buf.byteLength) {
				let len = 0;
				if (typeof wasm.vibe_native_win_cursor_name_len === 'function') {
					len = Math.max(0, Math.min(64, wasm.vibe_native_win_cursor_name_len(this.handle) | 0));
				} else {
					const maxLen = Math.min(64, buf.byteLength - raw);
					while (len < maxLen && buf[raw + len] !== 0) len++;
				}
				if (len > 0) {
					name = new TextDecoder().decode(buf.subarray(raw, raw + len));
				}
			}
		}
		const shape = mapNativeCursorName(name);
		if (shape !== this.lastCursorShape) {
			this.lastCursorShape = shape;
			this.cursor.shape(this.cursorEraSet, shape, false);
		}
	}

	private resetCursor(): void {
		this.lastCursorShape = null;
		const el = this.canvas;
		if (!el || !el.style || typeof el.style.removeProperty !== 'function') return;
		el.style.removeProperty('cursor');
		if (typeof el.closest === 'function') {
			el.closest<HTMLElement>('.vibebox-screen')?.style.removeProperty('cursor');
			el.closest<HTMLElement>('.vibebox-viewport')?.style.removeProperty('cursor');
			el.closest<HTMLElement>('.vibebox-runtime-central')?.style.removeProperty('cursor');
		}
	}

	private cancelPendingMove(): void {
		if (this.moveRafId) {
			if (typeof cancelAnimationFrame === 'function') {
				cancelAnimationFrame(this.moveRafId);
			}
			this.moveRafId = 0;
		}
		this.hasPendingMove = false;
	}

	private attachDisplay(container: HTMLElement): void {
		this.detachDisplay();
		let canvas = container.querySelector<HTMLCanvasElement>('canvas.vibebox-canvas');
		if (!canvas) {
			canvas = document.createElement('canvas');
			canvas.className = 'vibebox-canvas';
			container.appendChild(canvas);
		}
		canvas.hidden = false;
		canvas.style.display = '';
		canvas.width = this.width;
		canvas.height = this.height;
		this.canvas = canvas;
		this.ctx = canvas.getContext('2d', { alpha: false });
		this.lastCursorShape = 'arrow';
		this.updateCursorScale();
		this.cursor.shape(this.cursorEraSet, 'arrow', false);
		const text = container.querySelector<HTMLElement>('.vibebox-text-screen');
		if (text) text.hidden = true;
		if (container.tabIndex < 0) container.tabIndex = 0;

		const isKeyTargetActive = (ev: KeyboardEvent): boolean => {
			if (!this.keyboardEnabled || !this.wasm || !this.handle || !this.running || this.paused) return false;
			const activeEl = document.activeElement;
			const inVm = this.focused || Boolean(activeEl && container.contains(activeEl));
			if (!inVm) return false;
			if (isEditableOrMenuTarget(ev.target) || isEditableOrMenuTarget(activeEl)) return false;
			return true;
		};
		const hostKey = this.config.hostKey || 'ControlRight';
		const deliverScancodes = (codes: number[]): void => {
			if (!this.wasm || !this.handle) return;
			let dirty = false;
			let ext = false;
			for (const b of codes) {
				if (b === 0xe0) {
					ext = true;
					continue;
				}
				const pressed = (b & 0x80) === 0;
				const sc = (ext ? 0xe000 : 0) | (b & 0x7f);
				ext = false;
				if (this.wasm.vibe_native_win_key(this.handle, sc, pressed ? 1 : 0) !== 0) {
					dirty = true;
				}
			}
			if (dirty) this.paintFrame(false);
			this.pollHostLaunch();
			this.pollExeCoExecEvents();
		};
		const keydown = (ev: KeyboardEvent): void => {
			if (!isKeyTargetActive(ev)) return;
			this.unlockSystemAudio();
			const winCodes = winMetaShortcutScancode(ev);
			if (winCodes !== null) {
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) {
					deliverScancodes(winCodes);
				}
				return;
			}
			const taskMgrCodes = ctrlShiftEscShortcutScancode(ev);
			if (taskMgrCodes !== null) {
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) {
					deliverScancodes(taskMgrCodes);
				}
				return;
			}
			const printScreenCodes = printScreenShortcutScancode(ev);
			if (printScreenCodes !== null) {
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) {
					deliverScancodes(printScreenCodes);
				}
				return;
			}
			const altSpaceCodes = altSpaceShortcutScancode(ev);
			if (altSpaceCodes !== null) {
				ev.preventDefault();
				ev.stopPropagation();
				if (!ev.repeat) {
					deliverScancodes(altSpaceCodes);
				}
				return;
			}
			// Keep Alt+Tab (and Alt+Shift+Tab) inside the native desktop so the browser does not steal focus.
			if (ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'Tab') {
				ev.preventDefault();
				ev.stopPropagation();
				deliverScancodes(ev.shiftKey ? [0x2a, 0x38, 0x0f, 0x8f, 0xb8, 0xaa] : [0x38, 0x0f, 0x8f, 0xb8]);
				return;
			}
			const res = this.keyTracker.handleKeyDown(ev, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0) deliverScancodes(res.codes);
		};
		const keyup = (ev: KeyboardEvent): void => {
			const active = isKeyTargetActive(ev);
			if (
				active &&
				(winMetaShortcutScancode(ev) !== null ||
					ctrlShiftEscShortcutScancode(ev) !== null ||
					printScreenShortcutScancode(ev) !== null ||
					altSpaceShortcutScancode(ev) !== null)
			) {
				ev.preventDefault();
				ev.stopPropagation();
				return;
			}
			const res = this.keyTracker.handleKeyUp(ev, active, { hostKey });
			if (res.handled) {
				ev.preventDefault();
				ev.stopPropagation();
			}
			if (res.codes.length > 0 && this.running && !this.paused) deliverScancodes(res.codes);
		};
		const onPaste = (ev: ClipboardEvent): void => {
			if (!this.keyboardEnabled || !this.wasm || !this.handle || !this.running || this.paused) return;
			const activeEl = document.activeElement;
			const inVm = this.focused || Boolean(activeEl && container.contains(activeEl));
			if (!inVm) return;
			if (isEditableOrMenuTarget(ev.target) || isEditableOrMenuTarget(activeEl)) return;
			const text = ev.clipboardData?.getData('text/plain') ?? '';
			if (!text) return;
			ev.preventDefault();
			ev.stopPropagation();
			void this.sendText(text.slice(0, 4096));
		};

		const fitMode = (): 'contain' | 'fill' =>
			canvas.closest('.vibebox-stretch') ? 'fill' : 'contain';
		const guestXY = (ev: MouseEvent): { x: number; y: number; inside: boolean } | null => {
			const rect = canvas.getBoundingClientRect();
			if (rect.width <= 0 || rect.height <= 0 || this.width <= 0 || this.height <= 0) return null;
			return mapClientToGuestCoords(ev.clientX, ev.clientY, rect, this.width, this.height, fitMode());
		};
		const pointerButtonBit = (button: number): number => (button === 0 ? 1 : button === 2 ? 2 : button === 1 ? 4 : 0);
		let windowDragBound = false;
		this.lastSentX = -1;
		this.lastSentY = -1;
		this.lastSentButtons = -1;

		const deliverMouseCoords = (
			gx: number,
			gy: number,
			nextButtons: number,
			allowPaint: boolean,
			extraDirty = false
		): boolean => {
			if (!this.mouseEnabled || !this.wasm || !this.handle || !this.running || this.paused) return false;
			const changed = gx !== this.lastSentX || gy !== this.lastSentY || nextButtons !== this.lastSentButtons;
			let dirty = extraDirty;
			if (changed) {
				this.lastGuestX = gx;
				this.lastGuestY = gy;
				this.lastSentX = gx;
				this.lastSentY = gy;
				this.lastSentButtons = nextButtons;
				if (this.wasm.vibe_native_win_mouse(this.handle, gx, gy, nextButtons) !== 0) {
					dirty = true;
				}
				this.syncWasmCursor();
				this.syncWallpaperPreset();
				this.syncWasmVolume();
				this.pollHostLaunch();
				this.pollExeCoExecEvents();
			}
			if (dirty && allowPaint) {
				this.paintFrame(false);
				return false;
			}
			return dirty;
		};
		const resolveGuestMouse = (ev: MouseEvent, nextButtons: number): { gx: number; gy: number } | null => {
			if (!this.mouseEnabled || !this.wasm || !this.handle || !this.running || this.paused) return null;
			const p = guestXY(ev);
			if (!p) return null;
			if (!p.inside && nextButtons === 0 && !windowDragBound) return null;
			const maxX = Math.max(0, this.width - 1);
			const maxY = Math.max(0, this.height - 1);
			return {
				gx: Math.max(0, Math.min(maxX, Math.round(p.x))),
				gy: Math.max(0, Math.min(maxY, Math.round(p.y))),
			};
		};
		const flushPendingMove = (allowPaint: boolean): boolean => {
			if (this.moveRafId) {
				if (typeof cancelAnimationFrame === 'function') {
					cancelAnimationFrame(this.moveRafId);
				}
				this.moveRafId = 0;
			}
			if (!this.hasPendingMove) return false;
			const gx = this.pendingMoveX;
			const gy = this.pendingMoveY;
			const btns = this.pendingMoveButtons;
			this.hasPendingMove = false;
			return deliverMouseCoords(gx, gy, btns, allowPaint);
		};
		const queueMouseMove = (ev: MouseEvent, nextButtons: number): void => {
			const pos = resolveGuestMouse(ev, nextButtons);
			if (!pos) return;
			if (
				!this.hasPendingMove &&
				pos.gx === this.lastSentX &&
				pos.gy === this.lastSentY &&
				nextButtons === this.lastSentButtons
			) {
				return;
			}
			this.pendingMoveX = pos.gx;
			this.pendingMoveY = pos.gy;
			this.pendingMoveButtons = nextButtons;
			this.hasPendingMove = true;
			if (typeof requestAnimationFrame !== 'function') {
				flushPendingMove(true);
				return;
			}
			if (!this.moveRafId) {
				this.moveRafId = requestAnimationFrame(() => {
					this.moveRafId = 0;
					if (!this.destroyed && this.running) {
						flushPendingMove(true);
					} else {
						this.hasPendingMove = false;
					}
				});
			}
		};
		const sendMouseImmediate = (ev: MouseEvent, nextButtons: number): void => {
			const pendingDirty = flushPendingMove(false);
			const pos = resolveGuestMouse(ev, nextButtons);
			if (!pos) {
				if (pendingDirty) this.paintFrame(false);
				return;
			}
			deliverMouseCoords(pos.gx, pos.gy, nextButtons, true, pendingDirty);
		};
		const onWindowMove = (ev: MouseEvent): void => {
			if (this.buttons === 0) {
				detachWindowDrag();
				return;
			}
			if (typeof ev.buttons === 'number' && (ev.buttons & 7) === 0) {
				this.buttons = 0;
				detachWindowDrag();
				sendMouseImmediate(ev, 0);
				return;
			}
			const nextButtons = typeof ev.buttons === 'number' ? ev.buttons & 7 : this.buttons;
			this.buttons = nextButtons;
			queueMouseMove(ev, nextButtons);
		};
		const onWindowUp = (ev: MouseEvent): void => {
			let nextButtons = typeof ev.buttons === 'number' ? ev.buttons & 7 : this.buttons;
			nextButtons &= ~pointerButtonBit(ev.button);
			this.buttons = nextButtons;
			if (nextButtons === 0) detachWindowDrag();
			sendMouseImmediate(ev, nextButtons);
		};
		const attachWindowDrag = (): void => {
			if (windowDragBound) return;
			windowDragBound = true;
			window.addEventListener('mousemove', onWindowMove);
			window.addEventListener('mouseup', onWindowUp);
		};
		const detachWindowDrag = (): void => {
			if (!windowDragBound) return;
			windowDragBound = false;
			window.removeEventListener('mousemove', onWindowMove);
			window.removeEventListener('mouseup', onWindowUp);
		};
		const onMove = (ev: PointerEvent): void => {
			if (typeof ev.buttons === 'number') this.buttons = ev.buttons & 7;
			if (this.buttons === 0 && windowDragBound) detachWindowDrag();
			queueMouseMove(ev, this.buttons);
		};
		const onButtons = (ev: PointerEvent): void => {
			let nextButtons = typeof ev.buttons === 'number' ? ev.buttons & 7 : this.buttons;
			if (ev.type === 'pointerdown') {
				// Prevent browser autoscroll/pan mode and X11 paste on middle-click so
				// Edge and Win11 Notepad middle-click-to-close tabs receive bit 4 cleanly.
				if (ev.button === 1) ev.preventDefault?.();
				this.unlockSystemAudio();
				container.focus({ preventScroll: true });
				nextButtons |= pointerButtonBit(ev.button);
				attachWindowDrag();
				try {
					canvas.setPointerCapture?.(ev.pointerId);
				} catch {
					// Ignore synthetic or non-capturable pointer events so the click is still delivered.
				}
			} else if (ev.type === 'pointerup') {
				if (ev.button === 1) ev.preventDefault?.();
				nextButtons &= ~pointerButtonBit(ev.button);
				if (nextButtons === 0) detachWindowDrag();
				try {
					if (canvas.hasPointerCapture?.(ev.pointerId)) canvas.releasePointerCapture?.(ev.pointerId);
				} catch {
					// Ignore release errors on synthetic events.
				}
			}
			this.buttons = nextButtons;
			sendMouseImmediate(ev, nextButtons);
		};
		const releaseButtons = (): void => {
			detachWindowDrag();
			const pendingDirty = flushPendingMove(false);
			if (this.buttons !== 0) {
				this.buttons = 0;
				this.lastSentButtons = 0;
				if (this.mouseEnabled && this.wasm && this.handle && this.running && !this.paused) {
					if (
						this.wasm.vibe_native_win_mouse(this.handle, this.lastGuestX, this.lastGuestY, 0) !== 0 ||
						pendingDirty
					) {
						this.schedulePaint();
					}
				}
			} else if (pendingDirty) {
				this.schedulePaint();
			}
			this.syncWasmCursor();
		};
		const onPointerLeave = (): void => {
			if (this.buttons === 0) {
				this.resetCursor();
			}
		};
		const onLostCapture = (): void => {
			releaseButtons();
		};
		let wheelRemainder = 0;
		let lastWheelTime = 0;
		const onWheel = (ev: WheelEvent): void => {
			if (!this.mouseEnabled || !this.wasm || !this.handle || !this.running || this.paused || ev.deltaY === 0) return;
			ev.preventDefault();
			let notches = 0;
			if (ev.deltaMode === 1) {
				wheelRemainder = 0;
				notches =
					ev.deltaY >= 0
						? Math.max(1, Math.round(ev.deltaY / 3))
						: -Math.max(1, Math.round(Math.abs(ev.deltaY) / 3));
			} else {
				const unit = ev.deltaMode === 2 ? 1 : 100;
				const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
				const step = ev.deltaY / unit;
				if ((wheelRemainder !== 0 && Math.sign(step) !== Math.sign(wheelRemainder)) || now - lastWheelTime > 600) {
					wheelRemainder = 0;
				}
				lastWheelTime = now;
				wheelRemainder += step;
				notches = Math.trunc(wheelRemainder);
				if (notches !== 0) {
					wheelRemainder -= notches;
				} else if (ev.deltaMode === 0 && Math.abs(ev.deltaY) >= 24) {
					notches = Math.sign(ev.deltaY);
					wheelRemainder = 0;
				}
			}
			if (notches !== 0) {
				if (typeof this.wasm.vibe_native_win_wheel === 'function') {
					if (this.wasm.vibe_native_win_wheel(this.handle, notches) !== 0) {
						this.paintFrame(false);
					}
					this.pollExeCoExecEvents();
				}
			}
		};
		const onContext = (ev: Event): void => ev.preventDefault();
		const onAuxClick = (ev: MouseEvent): void => {
			if (ev.button === 1) ev.preventDefault();
		};
		const onBlur = (): void => {
			releaseButtons();
			this.resetCursor();
			const codes = this.keyTracker.releaseAll();
			if (codes.length > 0) deliverScancodes(codes);
		};

		window.addEventListener('keydown', keydown, true);
		window.addEventListener('keyup', keyup, true);
		window.addEventListener('paste', onPaste, true);
		window.addEventListener('blur', onBlur);
		canvas.addEventListener('pointermove', onMove);
		canvas.addEventListener('pointerdown', onButtons);
		canvas.addEventListener('pointerup', onButtons);
		canvas.addEventListener('pointercancel', releaseButtons);
		canvas.addEventListener('pointerleave', onPointerLeave);
		canvas.addEventListener('lostpointercapture', onLostCapture);
		canvas.addEventListener('wheel', onWheel, { passive: false });
		canvas.addEventListener('contextmenu', onContext);
		canvas.addEventListener('auxclick', onAuxClick);

		this.forwardNativePointer = (type, ev) => {
			if (type === 'pointerdown' || type === 'pointerup') {
				onButtons(ev as PointerEvent);
			} else if (type === 'pointermove') {
				onMove(ev as PointerEvent);
			} else if (type === 'pointercancel') {
				releaseButtons();
			} else if (type === 'wheel') {
				onWheel(ev as WheelEvent);
			} else if (type === 'contextmenu') {
				onContext(ev);
			}
		};
		this.compositor = new WindowCompositorLayer({
			container,
			baseCanvas: canvas,
			callbacks: {
				onNativePointerEvent: (type, ev) => {
					this.forwardNativePointer?.(type, ev);
				},
			},
		});

		if (!this.comWebViewHost && typeof document !== 'undefined') {
			const domHost = new ComWebViewDomHost(container, {
				guestWidth: this.width,
				guestHeight: this.height,
				viewportWidth: container.clientWidth || this.width,
				viewportHeight: container.clientHeight || this.height,
			});
			this.attachComWebViewHost(domHost, true);
		}

		let ro: ResizeObserver | null = null;
		if (typeof ResizeObserver !== 'undefined') {
			ro = new ResizeObserver(() => {
				this.compositor?.updateLayout();
				if (this.comWebViewHost instanceof ComWebViewDomHost) {
					this.comWebViewHost.updateViewportMetrics({
						guestWidth: this.width,
						guestHeight: this.height,
						viewportWidth: container.clientWidth || this.width,
						viewportHeight: container.clientHeight || this.height,
					});
				}
			});
			ro.observe(canvas);
		}

		this.cleanup.push(() => {
			detachWindowDrag();
			ro?.disconnect();
			this.forwardNativePointer = null;
			this.closeAllComWebViews();
			this.comWebViewRegistry?.disposeAll();
			this.comWebViewRegistry = null;
			this.comActivator = null;
			if (this.comWebViewHostOwned && this.comWebViewHost instanceof ComWebViewDomHost) {
				this.comWebViewHost.dispose();
			}
			this.comWebViewHost = null;
			this.comWebViewHostOwned = false;
			this.compositor?.dispose();
			this.compositor = null;
			window.removeEventListener('keydown', keydown, true);
			window.removeEventListener('keyup', keyup, true);
			window.removeEventListener('paste', onPaste, true);
			window.removeEventListener('blur', onBlur);
			canvas.removeEventListener('pointermove', onMove);
			canvas.removeEventListener('pointerdown', onButtons);
			canvas.removeEventListener('pointerup', onButtons);
			canvas.removeEventListener('pointercancel', releaseButtons);
			canvas.removeEventListener('pointerleave', onPointerLeave);
			canvas.removeEventListener('lostpointercapture', onLostCapture);
			canvas.removeEventListener('wheel', onWheel);
			canvas.removeEventListener('contextmenu', onContext);
			canvas.removeEventListener('auxclick', onAuxClick);
		});
	}

	private detachDisplay(): void {
		this.cancelPendingMove();
		this.resetCursor();
		for (const fn of this.cleanup.splice(0)) fn();
	}

	async stop(): Promise<void> {
		const wasRunning = this.running;
		this.running = false;
		this.paused = false;
		this.startupChimePending = false;
		this.cancelPendingMove();
		if (this.rafId) {
			cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
		if (this.paintRafId) {
			cancelAnimationFrame(this.paintRafId);
			this.paintRafId = 0;
		}
		this.flushGuestPersistence();
		void this.persistNativeSnapshot();
		this.dismissParityBugCheckOverlay();
		this.activeParityBugCheck = null;
		this.exeCoExecutor.dispose();
		this.clearAudioShutdownDisposeTimer();
		if (wasRunning && !this.audioMuted) {
			this.playSystemSound('shutdown');
			this.audioShutdownDisposeTimer = setTimeout(() => {
				this.audioShutdownDisposeTimer = null;
				if (!this.running) {
					this.systemAudio.dispose();
				}
			}, SHUTDOWN_AUDIO_DISPOSE_DELAY_MS);
			unrefTimer(this.audioShutdownDisposeTimer);
		} else {
			this.systemAudio.dispose();
		}
		this.resetCursor();
		vibeBoxStore.setState(this.vmId, 'powered-off');
		this.callbacks.onStopped?.();
	}

	async pause(): Promise<void> {
		if (!this.running || this.paused) return;
		this.paused = true;
		vibeBoxStore.setState(this.vmId, 'paused');
	}

	resume(): void {
		if (this.destroyed || !this.handle) return;
		this.paused = false;
		this.running = true;
		this.lastTickMs = performance.now();
		this.fpsWindowStart = this.lastTickMs;
		this.fpsWindowTicks = 0;
		this.scheduleLoop();
		vibeBoxStore.setState(this.vmId, 'running');
	}

	setPaused(paused: boolean): void {
		if (paused) {
			void this.pause();
		} else {
			this.resume();
		}
	}

	reset(): void {
		this.cancelPendingMove();
		this.buttons = 0;
		this.keyTracker.releaseAll();
		this.closeAllComWebViews();
		this.exeCoExecutor.setEnabled(false);
		this.exeCoExecutor.setEnabled(this.exeReplacementDefault);
		void this.clearPersistedNativeSnapshot();
		if (!this.wasm || !this.handle) return;
		try {
			const editionId = nativeWinEditionIdForVm(this.config);
			this.wallpaperUploadSeq++;
			this.clearWasmWallpaper();
			this.wasm.vibe_native_win_destroy(this.handle);
			this.handle = this.wasm.vibe_native_win_create(editionId, this.width, this.height);
			this.startedAt = Date.now();
			this.lastTickMs = performance.now();
			this.fpsWindowStart = this.lastTickMs;
			this.fpsWindowTicks = 0;
			if (this.handle) {
				const resetHandle = this.handle;
				this.editionId = editionId;
				this.lastWallpaperPreset = 0;
				this.clearWasmWallpaper();
				this.syncWallClock();
				this.systemAudio.setVolume(this.audioVolume);
				this.systemAudio.setMuted(this.audioMuted);
				const hasEditionWallpaper =
					Boolean(wallpaperUrlForEdition(editionId)) &&
					typeof this.wasm.vibe_native_win_set_wallpaper_rgba === 'function';
				const hasRealIcons = typeof this.wasm.vibe_native_win_set_icon_rgba === 'function';
				if (hasEditionWallpaper || hasRealIcons) {
					const wallpaperUpload = hasEditionWallpaper
						? this.uploadWallpaperForEdition(editionId, 0, { paintAfterUpload: false })
						: Promise.resolve(false);
					const iconsUpload = hasRealIcons
						? this.uploadRealIcons(editionId, { paintAfterUpload: false })
						: Promise.resolve(false);
					void this.awaitWithTimeout(
						Promise.all([wallpaperUpload, iconsUpload]),
						WALLPAPER_FRAME1_TIMEOUT_MS
					).then((assetsInTime) => {
						if (this.destroyed || this.handle !== resetHandle) return;
						this.paintFrame(true);
						if (!assetsInTime) {
							void wallpaperUpload.then((uploaded) => {
								if (uploaded && !this.destroyed && this.running && this.handle === resetHandle) {
									this.paintFrame(false);
								}
							});
							void iconsUpload.then((uploaded) => {
								if (uploaded && !this.destroyed && this.running && this.handle === resetHandle) {
									this.paintFrame(false);
								}
							});
						}
					});
				} else {
					this.paintFrame(true);
				}
				this.uploadFontAtlas(editionId);
				this.uploadMonoFontAtlas(editionId);
				this.uploadMsstylesParts(editionId);
				void this.hydrateHotResumeTable(editionId);
			}
		} catch {
			this.handle = 0;
		}
	}

	restart(): void {
		this.reset();
	}

	acpiShutdown(): void {
		void this.stop();
	}

	focus(): void {
		this.container?.focus({ preventScroll: true });
	}

	async sendCtrlAltDel(): Promise<void> {
		await this.launchNativeCommand('taskmgr.exe');
	}

	async sendCtrlAltBackspace(): Promise<void> {
		// No-op on native Windows desktop.
	}

	async sendScancodes(codes: number[]): Promise<void> {
		if (!this.wasm || !this.handle) return;
		let dirty = false;
		let ext = false;
		for (const b of codes) {
			if (b === 0xe0) {
				ext = true;
				continue;
			}
			const pressed = (b & 0x80) === 0;
			const sc = (ext ? 0xe000 : 0) | (b & 0x7f);
			ext = false;
			if (this.wasm.vibe_native_win_key(this.handle, sc, pressed ? 1 : 0) !== 0) {
				dirty = true;
			}
		}
		if (dirty) this.paintFrame(false);
		this.pollHostLaunch();
		this.pollExeCoExecEvents();
	}

	async sendText(text: string): Promise<void> {
		if (!text) return;
		for (const ch of text) {
			const entry = NATIVE_TEXT_KEYS.get(ch);
			if (!entry) continue;
			const make = domCodeToPs2Scancodes(entry.code, false);
			const brk = domCodeToPs2Scancodes(entry.code, true);
			if (make && brk) {
				await this.sendScancodes(entry.shift ? [0x2a, ...make, ...brk, 0xaa] : [...make, ...brk]);
			}
		}
	}

	async sendKeys(keys: string | number[]): Promise<void> {
		if (Array.isArray(keys)) {
			await this.sendScancodes(keys);
			return;
		}
		if (typeof keys === 'string') {
			await this.sendText(keys);
		}
	}

	async launchNativeCommand(cmd: string): Promise<number> {
		return this.launchNativeCommandSync(cmd);
	}

	/**
	 * Launches any Windows `.exe`, catalog ID, or `vapp-*` bundle strictly inside
	 * the guest WASM desktop (never bouncing out to host UI windows).
	 */
	async launchCatalogApp(appIdOrExe: string): Promise<number> {
		const trimmed = appIdOrExe.trim();
		if (!trimmed) return -1;
		const pid = await this.launchNativeCommand(trimmed);
		if (pid >= 0) return pid;
		if (!this.cachedBundleIndex || !this.cachedAppIconManifest) {
			const [idx, icons] = await Promise.all([loadAppBundleIndex(), loadAppIconManifest()]);
			if (!this.destroyed) {
				this.cachedBundleIndex = idx;
				this.cachedAppIconManifest = icons;
			}
		}
		return this.launchHostBridgeApp(trimmed) ? 1 : -1;
	}

	getInstructionCounter(): number {
		return 0;
	}

	setKeyboardEnabled(enabled: boolean): void {
		this.keyboardEnabled = enabled;
	}

	setMouseEnabled(enabled: boolean): void {
		this.mouseEnabled = enabled;
	}

	sendMouse(x: number, y: number, buttons: number): void {
		if (!this.mouseEnabled || !this.wasm || !this.handle || !this.running || this.paused) return;
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		// Cancel any queued rAF pointermove so it cannot overwrite this explicit event.
		this.cancelPendingMove();
		const maxX = Math.max(0, this.width - 1);
		const maxY = Math.max(0, this.height - 1);
		const gx = Math.max(0, Math.min(maxX, Math.round(x)));
		const gy = Math.max(0, Math.min(maxY, Math.round(y)));
		const btn = buttons & 7;
		this.buttons = btn;
		this.lastGuestX = gx;
		this.lastGuestY = gy;
		this.lastSentX = gx;
		this.lastSentY = gy;
		this.lastSentButtons = btn;
		if (this.wasm.vibe_native_win_mouse(this.handle, gx, gy, btn) !== 0) {
			this.schedulePaint();
		}
		this.syncWasmCursor();
		this.syncWallpaperPreset();
		this.syncWasmVolume();
		this.pollHostLaunch();
		this.pollExeCoExecEvents();
	}

	lockMouse(): void {
		// Native desktop uses direct absolute pointer coordinates.
	}

	setSystemAudioVolume(level: number): void {
		this.systemAudio.setVolume(level);
		this.audioVolume = this.systemAudio.getVolume();
	}

	getSystemAudioVolume(): number {
		return this.systemAudio.getVolume();
	}

	setAudioMuted(muted: boolean): void {
		this.audioMuted = muted;
		this.systemAudio.setMuted(muted);
		if (!muted && this.startupChimePending && this.audioUnlocked && this.running && !this.destroyed) {
			this.startupChimePending = false;
			this.playSystemSound('startup');
		}
	}

	setCableConnected(_connected: boolean): void {}

	async attachSecondaryDisk(_slot: VmStorageSlot | null): Promise<void> {}

	setFocused(focused: boolean): void {
		this.focused = focused;
	}

	setVisible(_visible: boolean): void {}

	setScale(_mode: 'fit' | 'fill' | 'fixed', _scale?: number): void {}

	requestGuestResize(width: number, height: number): void {
		if (!Number.isFinite(width) || !Number.isFinite(height)) return;
		const w = Math.max(320, Math.min(2560, Math.round(width)));
		const h = Math.max(200, Math.min(2560, Math.round(height)));
		if (!this.wasm || !this.handle) {
			this.width = w;
			this.height = h;
			if (this.canvas) {
				this.canvas.width = w;
				this.canvas.height = h;
			}
			this.callbacks.onScreenSize?.(w, h, true);
			return;
		}
		if (this.wasm.vibe_native_win_resize(this.handle, w, h) === 0) {
			const actualW = this.wasm.vibe_native_win_width(this.handle) || w;
			const actualH = this.wasm.vibe_native_win_height(this.handle) || h;
			this.width = actualW;
			this.height = actualH;
			if (this.canvas) {
				this.canvas.width = actualW;
				this.canvas.height = actualH;
			}
			this.reuploadActiveWallpaperOnResize(actualW, actualH);
			this.paintFrame(true, false);
			this.pollExeCoExecEvents();
			this.callbacks.onScreenSize?.(actualW, actualH, true);
		}
	}

	requestDisplayResize(width: number, height: number): void {
		this.requestGuestResize(width, height);
	}

	getNativeDisplaySize(): { width: number; height: number; isGraphical: boolean } {
		return { width: this.width, height: this.height, isGraphical: true };
	}

	getInstance(): unknown {
		return this.handle ? { wasm: this.wasm, handle: this.handle } : null;
	}

	isRunning(): boolean {
		return this.running;
	}

	isPaused(): boolean {
		return this.paused;
	}

	isAudioMuted(): boolean {
		return this.audioMuted;
	}

	isCableConnected(): boolean {
		return false;
	}

	isRemote(): boolean {
		return false;
	}

	capturePreview(): string | null {
		if (!this.canvas || !this.handle) return this.lastPreview;
		this.lastPreview = this.canvas.toDataURL('image/png');
		return this.lastPreview;
	}

	captureScreenshot(): string | null {
		if (!this.canvas || !this.handle) return this.lastScreenshot;
		this.lastScreenshot = this.canvas.toDataURL('image/png');
		return this.lastScreenshot;
	}

	private nativeSnapshotStorageKey(): string {
		return this.vmId || iconSlugForEdition(this.editionId);
	}

	private syncPostNativeSnapshotRestore(): void {
		const wasm = this.wasm;
		if (!wasm || !this.handle) return;
		if (typeof wasm.vibe_native_win_width === 'function') {
			const w = wasm.vibe_native_win_width(this.handle) | 0;
			if (w > 0) this.width = w;
		}
		if (typeof wasm.vibe_native_win_height === 'function') {
			const h = wasm.vibe_native_win_height(this.handle) | 0;
			if (h > 0) this.height = h;
		}
		this.syncWallpaperPreset();
		this.syncWasmVolume();
		this.paintFrame(true);
	}

	saveNativeSnapshot(): Uint8Array | null {
		if (this.destroyed || !this.wasm || !this.handle) return null;
		const wasm = this.wasm;
		if (
			!wasm.memory ||
			typeof wasm.vibe_native_win_save_snapshot !== 'function' ||
			typeof wasm.vibe_native_win_snapshot_ptr !== 'function'
		) {
			return null;
		}
		try {
			const len = wasm.vibe_native_win_save_snapshot(this.handle) >>> 0;
			if (len === 0) return null;
			const ptr = wasm.vibe_native_win_snapshot_ptr(this.handle) >>> 0;
			const memLen = wasm.memory.buffer.byteLength;
			if (!ptr || ptr + len > memLen) return null;
			const out = new Uint8Array(len);
			out.set(new Uint8Array(wasm.memory.buffer, ptr, len));
			return out;
		} catch {
			return null;
		}
	}

	restoreNativeSnapshot(bytes: Uint8Array): boolean {
		if (this.destroyed || !this.wasm || !this.handle) return false;
		if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return false;
		const wasm = this.wasm;
		if (
			!wasm.memory ||
			typeof wasm.vibe_native_win_restore_snapshot !== 'function' ||
			typeof wasm.vibe_alloc !== 'function' ||
			typeof wasm.vibe_free !== 'function'
		) {
			return false;
		}
		const len = bytes.byteLength;
		let ptr = 0;
		try {
			ptr = wasm.vibe_alloc(len) >>> 0;
			if (!ptr || ptr + len > wasm.memory.buffer.byteLength) return false;
			new Uint8Array(wasm.memory.buffer, ptr, len).set(bytes);
			const rc = wasm.vibe_native_win_restore_snapshot(this.handle, ptr, len) | 0;
			if (rc !== 0) return false;
			this.syncPostNativeSnapshotRestore();
			return true;
		} catch {
			return false;
		} finally {
			if (ptr) {
				try {
					wasm.vibe_free(ptr, len);
				} catch {
					// Ignore free errors if WASM instance was torn down.
				}
			}
		}
	}

	async persistNativeSnapshot(): Promise<boolean> {
		const bytes = this.saveNativeSnapshot();
		if (!bytes || bytes.byteLength === 0) return false;
		return this.nativeSnapshotStorage.save(this.nativeSnapshotStorageKey(), bytes);
	}

	async restorePersistedNativeSnapshot(): Promise<boolean> {
		if (this.destroyed || !this.wasm || !this.handle) return false;
		const bytes = await this.nativeSnapshotStorage.load(this.nativeSnapshotStorageKey());
		if (!bytes || bytes.byteLength === 0 || this.destroyed) return false;
		return this.restoreNativeSnapshot(bytes);
	}

	async clearPersistedNativeSnapshot(): Promise<boolean> {
		return this.nativeSnapshotStorage.clear(this.nativeSnapshotStorageKey());
	}

	exportNativeSnapshotBlob(): Blob | null {
		const bytes = this.saveNativeSnapshot();
		if (!bytes || !isVbs2SnapshotBytes(bytes)) return null;
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		return new Blob([copy.buffer], { type: 'application/octet-stream' });
	}

	importNativeSnapshotBuffer(buf: ArrayBuffer | Uint8Array): boolean {
		let bytes: Uint8Array;
		if (buf instanceof Uint8Array) {
			bytes = buf;
		} else if (buf instanceof ArrayBuffer) {
			bytes = new Uint8Array(buf);
		} else {
			return false;
		}
		if (!isVbs2SnapshotBytes(bytes)) return false;
		return this.restoreNativeSnapshot(bytes);
	}

	async saveState(): Promise<ArrayBuffer> {
		const bytes = this.saveNativeSnapshot();
		if (!bytes) {
			throw new Error('vibeDOS Native snapshot save is unavailable or failed.');
		}
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		return copy.buffer;
	}

	async restoreState(buf: ArrayBuffer): Promise<void> {
		if (!(buf instanceof ArrayBuffer) || buf.byteLength === 0) {
			throw new Error('vibeDOS Native snapshot restore requires a non-empty VBS2 buffer.');
		}
		if (!this.restoreNativeSnapshot(new Uint8Array(buf))) {
			throw new Error('vibeDOS Native failed to restore VBS2 snapshot.');
		}
	}

	getGuestFsSource(): ExplorerFsSource | null {
		const mount = getMountedVmDisk(this.vmId);
		return mount ? createMountedDiskSource(mount) : null;
	}

	getStats(): VmSessionStats {
		return {
			running: this.running,
			paused: this.paused,
			startedAt: this.startedAt,
			uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
			memoryMb: this.config.memoryMb,
			cpuCount: Math.max(1, Math.min(32, Math.floor(this.config.cpuCount ?? 1))),
			engine: this.engine,
			net: { txPackets: 0, rxPackets: 0, txBytes: 0, rxBytes: 0 },
			diskReads: 0,
			diskWrites: 0,
		};
	}

	async dispose(): Promise<void> {
		return this.destroy();
	}

	async destroy(): Promise<void> {
		if (this.destroyed) return;
		const finalSnapshot = this.saveNativeSnapshot();
		this.destroyed = true;
		this.running = false;
		this.paused = false;
		this.startupChimePending = false;
		this.clearAudioShutdownDisposeTimer();
		this.flushGuestPersistence();
		if (finalSnapshot && finalSnapshot.byteLength > 0) {
			void this.nativeSnapshotStorage.save(this.nativeSnapshotStorageKey(), finalSnapshot);
		}
		this.dismissParityBugCheckOverlay();
		this.activeParityBugCheck = null;
		this.exeCoExecutor.dispose();
		this.systemAudio.dispose();
		this.unregisterReplayVerifier();
		this.cancelPendingMove();
		if (this.rafId) {
			cancelAnimationFrame(this.rafId);
			this.rafId = 0;
		}
		if (this.paintRafId) {
			cancelAnimationFrame(this.paintRafId);
			this.paintRafId = 0;
		}
		this.detachDisplay();
		this.trackedElectronWindows.clear();
		ElectronWindowsHost.closeAll(this.container);
		if (this.wasm && this.handle) {
			this.wasm.vibe_native_win_destroy(this.handle);
			this.handle = 0;
		}
		this.wasm = null;
		if (activeVmSessions.get(this.vmId) === this) {
			activeVmSessions.delete(this.vmId);
			vibeBoxStore.setState(this.vmId, 'powered-off');
		}
	}
}
