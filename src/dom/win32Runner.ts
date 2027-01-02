import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { openVibeosApp } from './appRegistry';
import { getStompController, stompFetch } from './browser';
import { transportFetch } from './stompFetch';
import { getKernel } from './kernel';
import {
	recordWin32NetworkTransfer,
	registerLiveWin32Process,
	win32SystemProvider,
	type LiveWin32ProcessHandle,
} from './win32ProcessRegistry';
import { NtKernel } from '../nt/ntoskrnl';
import type { NtFsLike } from '../nt/types';
import {
	ensureCatalogBinary,
	getDefaultPrefixManager,
	getPrefixPath,
	loadPrefixHivesIntoRegistry,
	provisionWindowsPrefix,
} from '../nt/prefixManager';
import { getOsFallbackChain } from '../nt/windowsCatalog';
import {
	fetchPortableAppIndex,
	fetchPortableAppManifest,
	installPortableAppPackage,
	seedPortableAppIndexToRootfs,
	selectPortableAppVersion,
	type PortableAppClientOptions,
	type PortableAppIndex,
	type PortableAppKind,
} from '../nt/appPackageManager';
import { getPeStubRegistry } from '../nt/peStubPack';
import { fetchWithAppBundle, loadAppBundleIndex, openAppBundle } from '../nt/appBundles';
import {
	APP_BUNDLE_CACHE_NAME,
	defaultChunkedBundleResolver,
	matchChunkedBundleUrl,
	resolveChunkedBundleAsset,
	type ChunkedBundleProgress,
} from './chunkedAppBundle';
import {
	enableStudioDefaultDockLayoutFlags,
	enableStudioLocalCoreScriptsFlag,
} from '../nt/x86hle/robloxDockLayout';
import {
	decodeHleSnapshot,
	decodeHleSnapshotFromChunks,
	restoreX86HleSnapshot,
	restoreX86HleSnapshotAsync,
	type HleSnapshot,
	type HleSnapshotManifest,
} from '../nt/x86hle/hleSnapshot';
import { bindStudioAotModules, defaultAotWasmLoader } from '../nt/x86hle/aotWasmLoader';
import { resetExplorerDllState } from '../nt/x86hle/explorerDlls';
import {
	fetchAppPreviewCatalog,
	fetchWarmAppSnapshot,
	restoreAppSnapshot,
	type AppPreviewCatalog,
	type AppPreviewCatalogEntry,
	type DecodedAppSnapshot,
} from '../nt/x86hle/appSnapshot';
import { ensureOsWasmModulesInitialized } from '../nt/x86hle/osWasmInit';
import { BundleOverlayFs, getInteractiveBootConfig, X86HleKernel, type X86HleRunResult, type X86HleStepLoopHandle } from '../nt/x86hle/runner';
import {
	deliverRobloxStudioAuthCallback,
	notifyRobloxTestModeLaunch,
	onRobloxTestModeLaunch,
	type RobloxStudioTestModeLaunchEvent,
} from '../nt/x86hle/robloxAuthPipe';
import {
	handoffStudioPlaceToWebClient,
	type NtVfsReaderLike,
	type RobloxClientHandoffResult,
} from '../nt/x86hle/robloxClientHandoff';
import {
	createGuestPlaceOpenHandler,
	isStudioPlaceOpenDialog,
} from '../nt/x86hle/robloxPlaceOpen';
import {
	computeOverlayRect,
	RobloxViewportBridge,
	STUDIO_GRAPHICS_MODE_NO_GRAPHICS,
	STUDIO_VIEWPORT_SCHEMA_VERSION,
	type OverlayCanvasRect,
	type QOgreWidgetRect,
	type RobloxViewportBridgeOptions,
} from '../nt/x86hle/robloxViewportBridge';
import {
	buildStudioMimePayload,
	mapCanvasPointerToQogre,
	ToolboxDragController,
	translateKeyEvent,
	translatePointerEvent,
	translateWheelEvent,
	type DomKeyEventLike,
	type DomPointerEventLike,
	type DomWheelEventLike,
	type QogreKeyDispatch,
	type QogrePointerDispatch,
	type QogreWheelDispatch,
	type StudioAssetKind,
	type ToolboxDragSnapshot,
	type ToolboxDropDispatch,
} from '../nt/x86hle/robloxToolboxDnd';

// Single main-thread factory choke point for X86HleKernel: ensures default-on OS
// WASM modules (ddraw, gdi, gfx, crt-num) are initialized and installed before any
// guest code runs on the main thread.
async function createMainThreadHleKernel(
	options: ConstructorParameters<typeof X86HleKernel>[0],
): Promise<X86HleKernel> {
	await ensureOsWasmModulesInitialized();
	return new X86HleKernel(options);
}

export const ROBLOX_STUDIO_HOST_GEOMETRY = {
	mainWindow: {
		w32Class: 'Qt5159QWindowIcon',
		clientWidth: 1024,
		clientHeight: 708,
		hostWidth: 1026,
		hostHeight: 740,
		footerText: 'Roblox Studio Version 0.578.0.5780566 https://roblox.int.eli.gift',
	},
	loginDialog: {
		clientWidth: 480,
		clientHeight: 173,
		hostWidth: 482,
		hostHeight: 205,
		background: '#ffffff',
		icon: { x: 39, y: 40, width: 46, height: 45, stroke: '#f06c6c' },
		browserButton: {
			label: 'Login via Browser',
			x: 95,
			y: 107,
			width: 177,
			height: 29,
			fill: '#00a2ff',
		},
		studioButton: {
			label: 'Login via Studio',
			x: 279,
			y: 106,
			width: 165,
			height: 31,
			gapAfterBrowserButton: 7,
			fill: '#ffffff',
			borderWidth: 1,
		},
	},
	webView2AuthDialog: {
		minWidth: 500,
		minHeight: 614,
		hiddenUntilNavigationCompleted: true,
	},
} as const;

// Real Roblox Studio WebView2 authorization dialog (0x1007c) sizing formula:
// h = max((parentH / 10) * 8, 614), w = max((h / 10) * 6, 500) using C++ integer division.
export function computeRobloxWebView2AuthDialogSize(parentHeight: number): { width: number; height: number } {
	const safeParentH = Number.isFinite(parentHeight) ? Math.max(0, Math.trunc(parentHeight)) : 0;
	const height = Math.max(Math.trunc(safeParentH / 10) * 8, ROBLOX_STUDIO_HOST_GEOMETRY.webView2AuthDialog.minHeight);
	const width = Math.max(Math.trunc(height / 10) * 6, ROBLOX_STUDIO_HOST_GEOMETRY.webView2AuthDialog.minWidth);
	return { width, height };
}

interface MountedWin32WebView2Host {
	adapter: WebView2HostAdapter;
	syncContainers: () => void;
	dispose: () => void;
}

function createWin32WebView2Host(
	stage: HTMLElement,
	callbacks: Pick<
		StompWebView2HostOptions,
		'onNavigationStarting' | 'onNavigationCompleted' | 'onWebMessageFromPage' | 'onLaunchingExternalUriScheme'
	> = {},
	options: { appId?: string } = {},
): MountedWin32WebView2Host {
	const activeControllers = new Set<number>();
	const baseAdapter = createStompWebView2Host({
		getHostContainer: (hwnd) => {
			if (!stage.isConnected) return null;
			const inStage =
				stage.querySelector<HTMLElement>(`[data-hwnd="${hwnd}"] > .w32-client`) ??
				stage.querySelector<HTMLElement>(`[data-hwnd="${hwnd}"]`);
			if (inStage) return inStage;
			const doc = stage.ownerDocument;
			const inDoc =
				doc?.querySelector<HTMLElement>(`[data-hwnd="${hwnd}"] > .w32-client`) ??
				doc?.querySelector<HTMLElement>(`[data-hwnd="${hwnd}"]`);
			return inDoc ?? stage;
		},
		stompProxyUrl: (url) => (/^https?:\/\//i.test(url) ? `/stomp/service/${encodeURIComponent(url)}` : url),
		createStompFrame: (iframe) =>
			getStompController()
				.then((ctrl) => ctrl.createFrame(iframe))
				.catch(() => null),
		...callbacks,
	});
	const resolveSurfaceBounds = (bounds: WebView2Rect): WebView2Rect => {
		const w = bounds.right - bounds.left;
		const h = bounds.bottom - bounds.top;
		if (options.appId === 'roblox-studio' && (w <= 0 || h <= 0)) {
			const parentH = Math.round(stage.getBoundingClientRect().height) || ROBLOX_STUDIO_HOST_GEOMETRY.mainWindow.clientHeight;
			const fallback = computeRobloxWebView2AuthDialogSize(parentH);
			return { left: 0, top: 0, right: fallback.width, bottom: fallback.height };
		}
		return bounds;
	};
	const adapter: WebView2HostAdapter = {
		...baseAdapter,
		createSurface(controllerId, hwnd, bounds, visible) {
			activeControllers.add(controllerId);
			baseAdapter.createSurface(controllerId, hwnd, resolveSurfaceBounds(bounds), visible);
		},
		close(controllerId) {
			activeControllers.delete(controllerId);
			baseAdapter.close(controllerId);
		},
	};
	return {
		adapter,
		syncContainers: () => {
			baseAdapter.syncContainers?.();
		},
		dispose: () => {
			for (const id of [...activeControllers]) {
				baseAdapter.close(id);
			}
			activeControllers.clear();
		},
	};
}

interface WorkerWebView2Message {
	type: 'webview2';
	op: string;
	controllerId: number;
	hwnd?: number;
	bounds?: WebView2Rect;
	visible?: boolean;
	zoomFactor?: number;
	color?: WebView2Color;
	url?: string;
	virtualHosts?: Array<[string, VirtualHostMapping]>;
	html?: string;
	script?: string;
	scriptId?: string;
	requestId?: number;
	message?: string;
	isJson?: boolean;
	hostName?: string;
	folderPath?: string;
	accessKind?: number;
}

function dispatchWorkerWebView2Message(
	adapter: WebView2HostAdapter,
	msg: WorkerWebView2Message,
	onExecuteScriptResult?: (controllerId: number, requestId: number, resultJson: string) => void,
): void {
	const cid = msg.controllerId;
	switch (msg.op) {
		case 'createSurface':
			if (msg.bounds) adapter.createSurface(cid, msg.hwnd ?? 0, msg.bounds, msg.visible ?? true);
			return;
		case 'updateBounds':
			if (msg.bounds) adapter.updateBounds(cid, msg.bounds, msg.zoomFactor ?? 1);
			return;
		case 'setVisible':
			adapter.setVisible(cid, msg.visible ?? true);
			return;
		case 'setBackgroundColor':
			if (msg.color) adapter.setBackgroundColor?.(cid, msg.color);
			return;
		case 'navigate':
			adapter.navigate(cid, msg.url ?? 'about:blank', new Map(msg.virtualHosts ?? []));
			return;
		case 'navigateToString':
			adapter.navigateToString(cid, msg.html ?? '');
			return;
		case 'reload':
			adapter.reload(cid);
			return;
		case 'stop':
			adapter.stop(cid);
			return;
		case 'goBack':
			adapter.goBack?.(cid);
			return;
		case 'goForward':
			adapter.goForward?.(cid);
			return;
		case 'executeScript': {
			const script = msg.script ?? '';
			const reqId = msg.requestId;
			if (reqId !== undefined && onExecuteScriptResult) {
				if (adapter.executeScriptAsync) {
					void adapter.executeScriptAsync(cid, script).then(
						(resultJson) => onExecuteScriptResult(cid, reqId, resultJson),
						() => onExecuteScriptResult(cid, reqId, 'null'),
					);
				} else {
					const resultJson = adapter.executeScript(cid, script);
					onExecuteScriptResult(cid, reqId, resultJson);
				}
			} else {
				adapter.executeScript(cid, script);
			}
			return;
		}
		case 'addDocumentCreatedScript':
			adapter.addDocumentCreatedScript(cid, msg.scriptId ?? '', msg.script ?? '');
			return;
		case 'removeDocumentCreatedScript':
			adapter.removeDocumentCreatedScript(cid, msg.scriptId ?? '');
			return;
		case 'postWebMessage':
			adapter.postWebMessage(cid, msg.message ?? '', msg.isJson !== false);
			return;
		case 'setVirtualHostMapping':
			adapter.setVirtualHostMapping?.(cid, msg.hostName ?? '', msg.folderPath ?? '', msg.accessKind ?? 0);
			return;
		case 'clearVirtualHostMapping':
			adapter.clearVirtualHostMapping?.(cid, msg.hostName ?? '');
			return;
		case 'close':
			adapter.close(cid);
			return;
	}
}
import {
	getWinXpMessageBoxIconUrl,
	renderWin32TextWithLinks,
	Win32HtmlRenderer,
	type Win32HtmlTheme,
	type Win32SecondaryWindowHost,
	type Win32WindowsTheme,
} from '../nt/x86hle/htmlRenderer';
import { openWin32HtmlHelp } from '../nt/x86hle/htmlHelpViewer';
import { peSubsystem, Win32SessionWorker, win32SessionWorkersEnabled } from './win32SessionWorker';
import {
	getWindowsEraIcon,
	UNIVERSAL_WINDOWS_PROGRAMS,
	type WindowsEraIconRole,
	type WindowsIconEra,
} from '../nt/x86hle/kernelDesktop';
import {
	isCleanWin32Title,
	isHelperWin32Window,
	selectPrimaryWin32Window,
	WINXP_ICON_BASE_URL,
	WS_THICKFRAME,
	type Win32BrowseFolderRequest,
	type Win32ColorDialogRequest,
	type Win32CompatProfile,
	type Win32FileDialogRequest,
	type Win32FontDialogRequest,
	type Win32FontDialogResult,
	type Win32MessageBoxEvent,
	type Win32RunFileDialogRequest,
	type Win32ShellExecuteRequest,
	type Win32WindowSnapshot,
	type Win32WindowTreeSnapshot,
} from '../nt/x86hle/win32Hle';
import { createFetchWinNetTransport, type WinNetTransport } from '../nt/x86hle/winNet';
import { defaultWinNetStreamOpener, type WinNetStream } from '../nt/x86hle/wispStream';
import { getRelayUrl } from './relayEndpoints';
import {
	createStompWebView2Host,
	type StompWebView2HostOptions,
	type VirtualHostMapping,
	type WebView2Color,
	type WebView2HostAdapter,
	type WebView2Rect,
} from '../nt/x86hle/webview2';
import {
	CAMPBELL_PALETTE_16,
	VGA_PALETTE_16,
	type ConhostSnapshot,
} from '../nt/x86hle/conhost';
import { extractPePrimaryIconDataUrl } from '../nt/x86hle/peIconExtractor';
import { HLE_OVERRIDE_DLLS } from '../nt/x86hle/peLoader';
import '../nt/x86hle/dwmCompositor.css';
import {
	createReactOsDriveFs,
	loadReactOsShellImages,
	activateReactOsVisualStyle,
	loadReactOsVisualStyleChrome,
	mountReactOsHives,
	REACTOS_SESSION_ENV,
	type ReactOsShellImages,
} from '../nt/reactosSystem';
import { vibeBoxStore } from './vibebox/model';
import { ensureVibeHotLoaded } from './vibebox/core/vibeHot';
import { loadLegacyDosMachine } from './vibebox/legacyDosLoader';
import {
	createVmMountedNtFs,
	registerPresetVmDisk,
	lookupVmPeStub,
	lookupVmPeStubAsync,
	normalizeVmRelPath,
	vmMountPathToWinPath,
	type MountedVmDisk,
} from './vmDiskMount';
import {
	buildSupermiumCommandLine,
	formatSupermiumProfileText,
	SUPERMIUM_ASSETS,
	SUPERMIUM_MOUNT_DIR,
	SUPERMIUM_VERSION,
	SupermiumProfiler,
} from '../nt/x86hle/supermiumRunner';
import { routeControlArgs, routeNtUtilityCommand } from './ntUtilityRoute';
import { startWin16Process } from './win16Process';
import {
	openNtAdminTools,
	openNtControlPanel,
	openNtMmc,
	openNtMsiPackage,
	openNtUtilityRoute,
	type NtMsiPackageSource,
	type NtUtilityContext,
} from './ntUtilityHost';
import {
	createWin32CatalogThumbNode,
	createWin32LivePreview,
	type LiveWin32PreviewController,
} from './win32LivePreview';

export interface BundledWin32AppExtraFile {
	url: string;
	name: string;
}

export interface BundledWin32AppExtraDir {
	url: string;
	name: string;
}

interface MemoizedExtraDirEntry {
	url: string;
	name: string;
	nameLower: string;
}

// Memoize expanded extraDirs listings per loaded manifest object and
// (bundleBaseUrl, urlWithSlash, dirFilePrefixLower, namePrefix) so relaunches
// skip rescanning manifest.files while automatically invalidating if a new
// manifest is fetched.
const extraDirListingCache = new WeakMap<object, Map<string, readonly MemoizedExtraDirEntry[]>>();

export interface BundledWin32AppSpec {
	id: string;
	title: string;
	exeUrl: string;
	exeName: string;
	companionExes?: readonly BundledWin32AppExtraFile[];
	manifestUrl?: string;
	extraFiles?: readonly BundledWin32AppExtraFile[];
	extraDirs?: readonly BundledWin32AppExtraDir[];
	args?: readonly string[];
	cwd?: string;
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	memoryMb?: number;
	maxMemoryMb?: number;
	env?: Record<string, string>;
	consoleStyle?: 'classic' | 'win11-terminal';
	preferGui?: boolean;
	compatProfile?: Win32CompatProfile;
}

let activeWin32SessionShutdown: ((flags: number) => void) | undefined;
let activeWin32SessionDesktopApi: DesktopAPI | undefined;
let activeWin32SessionEra: WindowsIconEra | undefined;

function resolveWin32HostApi(api: DesktopAPI): DesktopAPI {
	return activeWin32SessionDesktopApi ?? api;
}

function resolveWin32IconEra(profile?: Win32CompatProfile): WindowsIconEra {
	if (activeWin32SessionEra) return activeWin32SessionEra;
	return profile ?? getActiveWin32CompatOverride() ?? 'winxp';
}

import {
	getActiveWin32CompatOverride,
	getActiveWin32CompatProfile,
	getCachedVmExeIcon,
	isModernWin32CompatProfile,
	setCachedVmExeIcon,
	inferWindowsEraForVmMount,
	inferWin32CompatProfileForVmMount,
	inferWindowsEraIconRoleForExe,
	resolveInitialVmExeIcon,
	withWin32CompatProfile,
	type ResolvedVmExeIcon,
} from './win32RunnerMeta';
export {
	getActiveWin32CompatProfile,
	getCachedVmExeIcon,
	isModernWin32CompatProfile,
	setCachedVmExeIcon,
	inferWindowsEraForVmMount,
	inferWin32CompatProfileForVmMount,
	inferWindowsEraIconRoleForExe,
	resolveInitialVmExeIcon,
	withWin32CompatProfile,
	type ResolvedVmExeIcon,
};

const extractedAppPeIconCache = new Map<string, string>();

function withWin32SessionDesktopApi<T>(
	sessionApi: DesktopAPI,
	era: WindowsIconEra,
	fn: () => T,
): T {
	const prevApi = activeWin32SessionDesktopApi;
	const prevEra = activeWin32SessionEra;
	activeWin32SessionDesktopApi = sessionApi;
	activeWin32SessionEra = era;
	try {
		return fn();
	} finally {
		activeWin32SessionDesktopApi = prevApi;
		activeWin32SessionEra = prevEra;
	}
}

export function winThemeForProfile(profile?: Win32CompatProfile): Win32WindowsTheme {
	switch (profile) {
		case 'win11':
			return 'mica11';
		case 'win10':
		case 'win81':
			return 'fluent10';
		case 'win7':
			return 'aero';
		case 'winxp':
			return 'luna-blue';
		case 'win95':
		case 'win98':
		case 'winme':
		case 'winnt4':
		case 'win2k':
			return 'classic';
		default:
			return 'luna-blue';
	}
}

function catalogFallbackProfilesFor(
	targetProfile: Win32CompatProfile,
	defaultFallback: Win32CompatProfile,
): Win32CompatProfile[] {
	let ordered: Win32CompatProfile[];
	switch (targetProfile) {
		case 'win11':
			ordered = ['win10', 'win81', 'win7', 'winxp', 'win2k', 'winnt4', 'winme', 'win98', 'win95'];
			break;
		case 'win10':
			ordered = ['win11', 'win81', 'win7', 'winxp', 'win2k', 'winnt4', 'winme', 'win98', 'win95'];
			break;
		case 'win81':
			ordered = ['win7', 'win10', 'win11', 'winxp', 'win2k', 'winnt4', 'winme', 'win98', 'win95'];
			break;
		case 'win7':
			ordered = ['win81', 'win10', 'win11', 'winxp', 'win2k', 'winnt4', 'winme', 'win98', 'win95'];
			break;
		case 'winxp':
			ordered = ['win2k', 'win7', 'win81', 'win10', 'win11', 'winme', 'win98', 'win95', 'winnt4'];
			break;
		case 'win2k':
			ordered = ['winxp', 'winnt4', 'win7', 'winme', 'win98', 'win95', 'win81', 'win10', 'win11'];
			break;
		case 'winnt4':
			ordered = ['win2k', 'winxp', 'win98', 'win95', 'winme', 'win7', 'win81', 'win10', 'win11'];
			break;
		case 'winme':
			ordered = ['win98', 'win95', 'win2k', 'winxp', 'winnt4', 'win7', 'win81', 'win10', 'win11'];
			break;
		case 'win98':
			ordered = ['win95', 'winme', 'win2k', 'winxp', 'winnt4', 'win7', 'win81', 'win10', 'win11'];
			break;
		case 'win95':
			ordered = ['win98', 'winme', 'winnt4', 'win2k', 'winxp', 'win7', 'win81', 'win10', 'win11'];
			break;
		default:
			ordered = [defaultFallback, 'win2k', 'winxp', 'win7', 'win10', 'win11', 'win81', 'winnt4', 'winme', 'win98', 'win95'];
			break;
	}
	const seen = new Set<Win32CompatProfile>([targetProfile]);
	const result: Win32CompatProfile[] = [];
	for (const p of ordered) {
		if (!seen.has(p)) {
			seen.add(p);
			result.push(p);
		}
	}
	return result;
}



export function withWin32SessionShutdown<T>(onShutdown: (flags: number) => void, fn: () => T): T {
	const prev = activeWin32SessionShutdown;
	activeWin32SessionShutdown = onShutdown;
	try {
		return fn();
	} finally {
		activeWin32SessionShutdown = prev;
	}
}

async function initNtKernelForProfile(
	vibeFs: NtFsLike,
	compatProfile?: Win32CompatProfile,
): Promise<NtKernel> {
	let prefix: string | undefined;
	let kernelFs: NtFsLike = vibeFs;
	if (compatProfile) {
		const provisioned = getDefaultPrefixManager().getProvisioned(compatProfile);
		if (provisioned) {
			prefix = provisioned.prefixPath;
			kernelFs = provisioned.shadowFs;
		} else {
			const candidatePrefix = getPrefixPath(compatProfile);
			if (await vibeFs.exists(`${candidatePrefix}/prefix.json`)) {
				prefix = candidatePrefix;
			}
		}
	}
	const nk = new NtKernel(kernelFs, prefix);
	await nk.init();
	if (compatProfile) {
		await loadPrefixHivesIntoRegistry(compatProfile, nk.registry, vibeFs).catch(() => {});
	}
	return nk;
}

// Coalesce rapid Win32 emitWindowTree() bursts (e.g. 90-200 API calls during a Task Manager
// tab switch or ListView populate) into at most one DOM sync per animation frame.
function createCoalescedTreeSink(
	onFlush: (tree: Win32WindowTreeSnapshot) => void,
	shouldFlushImmediately?: (tree: Win32WindowTreeSnapshot) => boolean,
): { push: (tree: Win32WindowTreeSnapshot) => void; dispose: () => void } {
	let pending: Win32WindowTreeSnapshot | null = null;
	let rafId = 0;
	let disposed = false;

	const flush = (): void => {
		rafId = 0;
		if (disposed || !pending) return;
		const tree = pending;
		pending = null;
		onFlush(tree);
	};

	return {
		push(tree: Win32WindowTreeSnapshot): void {
			if (disposed) return;
			if (shouldFlushImmediately?.(tree)) {
				if (rafId !== 0) {
					cancelAnimationFrame(rafId);
					rafId = 0;
				}
				pending = null;
				onFlush(tree);
				return;
			}
			pending = tree;
			if (rafId === 0) {
				rafId = requestAnimationFrame(flush);
			}
		},
		dispose(): void {
			disposed = true;
			pending = null;
			if (rafId !== 0) {
				cancelAnimationFrame(rafId);
				rafId = 0;
			}
		},
	};
}

// Checked 2026-12-30: pages.eli.gift is unreachable (connect timeout/refused) and
// https://vibedos-catalog.pages.dev/vibedos/catalogs/companions/ (and mfc42u.dll.br) return HTTP 404.
// Keep pages.eli.gift until the companion DLL catalog is uploaded to vibedos-catalog.pages.dev.
const CATALOG_COMPANIONS_BASE = 'https://pages.eli.gift/vibedos/catalogs/companions/';
const KNOWN_CATALOG_COMPANIONS = new Set(['mfc42u.dll', 'getuname.dll', 'cards.dll']);
const catalogCompanionCache = new Map<string, Uint8Array>();
const catalogCompanionInFlight = new Map<string, Promise<Uint8Array | null>>();
const catalogBinaryMemCache = new Map<string, Uint8Array>();
const catalogBinaryInFlight = new Map<string, Promise<Uint8Array | null>>();

async function tryLoadCatalogCompanionDll(
	dllName: string,
	signal?: AbortSignal,
): Promise<Uint8Array | null> {
	const key = dllName.toLowerCase();
	if (!KNOWN_CATALOG_COMPANIONS.has(key)) return null;
	const cached = catalogCompanionCache.get(key);
	if (cached) return cached;
	const existing = catalogCompanionInFlight.get(key);
	if (existing) return existing;
	const pending = (async (): Promise<Uint8Array | null> => {
		try {
			const res = await fetchWithAppBundle(`${CATALOG_COMPANIONS_BASE}${encodeURIComponent(key)}.br`, {
				mode: 'cors',
				signal,
			});
			if (!res.ok) return null;
			const compressed = new Uint8Array(await res.arrayBuffer());
			const { decodeBrotliOffThread } = await import('./vibebox/brotliWorkerPool');
			const raw = await decodeBrotliOffThread(compressed);
			if (raw.byteLength >= 64) {
				catalogCompanionCache.set(key, raw);
				return raw;
			}
		} catch {
			// Fall back if companion is unavailable.
		}
		return null;
	})().finally(() => {
		catalogCompanionInFlight.delete(key);
	});
	catalogCompanionInFlight.set(key, pending);
	return pending;
}

async function tryLoadCatalogBinaryForProfile(
	vibeFs: NtFsLike,
	compatProfile: Win32CompatProfile | undefined,
	exeName: string,
	signal?: AbortSignal,
): Promise<Uint8Array | null> {
	const lowerName = exeName.toLowerCase();
	if (KNOWN_CATALOG_COMPANIONS.has(lowerName)) {
		const companion = await tryLoadCatalogCompanionDll(lowerName, signal);
		if (companion) return companion;
	}
	if (!compatProfile) return null;
	const cacheKey = `${compatProfile}:${lowerName}`;
	const memCached = catalogBinaryMemCache.get(cacheKey);
	if (memCached) return memCached;
	const existing = catalogBinaryInFlight.get(cacheKey);
	if (existing) return existing;
	const pending = (async (): Promise<Uint8Array | null> => {
		try {
			const materialized = await ensureCatalogBinary(compatProfile, exeName, vibeFs, {
				preferArch: 'x86',
				signal,
			});
			if (
				materialized &&
				materialized.resolved.entry.arch === 'x86' &&
				materialized.bytes.byteLength >= 64
			) {
				catalogBinaryMemCache.set(cacheKey, materialized.bytes);
				const sha = (materialized.resolved.entry as { sha256?: string }).sha256;
				if (sha) {
					void defaultAotWasmLoader.compileModuleForSha256(sha);
				}
				return materialized.bytes;
			}
		} catch {
			// Try companion DLL store before falling back.
		}
		return tryLoadCatalogCompanionDll(exeName, signal);
	})().finally(() => {
		catalogBinaryInFlight.delete(cacheKey);
	});
	catalogBinaryInFlight.set(cacheKey, pending);
	return pending;
}

export interface Win2kAppSpec {
	id: string;
	title: string;
	exePath: string;
	companionPaths?: readonly string[];
	source?: 'winxp' | 'win2k';
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	cwd?: string;
	baseUrl?: string;
	consoleStyle?: 'classic' | 'win11-terminal';
	preferGui?: boolean;
	compatProfile?: Win32CompatProfile;
}

export type WinXpAppSpec = Win2kAppSpec;

function basenameOf(path: string): string {
	const normalized = path.replace(/\\/g, '/');
	const idx = normalized.lastIndexOf('/');
	return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

async function readGuestFileBytesFromNt(
	ntKernel: NtKernel,
	guestPath: string,
): Promise<Uint8Array | null> {
	try {
		const posixPath = ntKernel.objectManager.windowsToPosix(guestPath);
		if (!(await ntKernel.fs.exists(posixPath))) return null;
		return await ntKernel.fs.readFileBytes(posixPath);
	} catch {
		return null;
	}
}

function scheduleStudioPlaceOpenForSelection(
	ntKernel: NtKernel,
	req: Win32FileDialogRequest,
	chosen: string,
	viewportHost?: MountedRobloxStudioViewportHost | null,
): void {
	if (!isStudioPlaceOpenDialog(req)) return;
	const handler = createGuestPlaceOpenHandler({
		readGuestFile: (guestPath) => readGuestFileBytesFromNt(ntKernel, guestPath),
		onPlaceParsed: async (_path, _doc, raw) => {
			if (viewportHost && !viewportHost.disposed) {
				await viewportHost.bridge.sendSnapshot(raw);
			}
		},
		onPlaceError: (guestPath, err) => {
			console.warn('[win32] Roblox Studio place open parse failed for %s:', guestPath, err);
		},
	});
	// Run after GetOpenFileNameW receives the chosen guest path so the real
	// guest handleFileOpen and Serializer::load path runs unblocked.
	queueMicrotask(() => {
		void handler.handleSelectedPath(chosen).catch(() => {});
	});
}

async function handleWin32FileDialog(
	ntKernel: NtKernel,
	req: Win32FileDialogRequest,
	viewportHost?: MountedRobloxStudioViewportHost | null,
): Promise<string | null> {
	const { showPortalFileChooser } = await import('../vgtk/platform/xdgPortal');
	let currentFolder = '/home/user';
	if (req.initialDir) {
		try {
			const candidate = ntKernel.objectManager.windowsToPosix(req.initialDir);
			if (await ntKernel.fs.exists(candidate)) {
				const st = await ntKernel.fs.stat(candidate);
				if (st.isDirectory) currentFolder = candidate;
			}
		} catch {
			// Fall back to /home/user if initialDir cannot be resolved.
		}
	}

	const filters = req.filters.length > 0
		? req.filters.map((f) => ({ name: f.name, patterns: f.patterns }))
		: undefined;

	let currentName: string | undefined;
	if (req.mode === 'save') {
		let base = req.defaultFile ? basenameOf(req.defaultFile) : '';
		if (!base) {
			base = req.defaultExt ? `untitled.${req.defaultExt.replace(/^\./, '')}` : 'untitled.txt';
		} else if (req.defaultExt && !base.includes('.')) {
			base = `${base}.${req.defaultExt.replace(/^\./, '')}`;
		}
		currentName = base;
	}

	let res;
	try {
		res = await showPortalFileChooser({
			mode: req.mode,
			title: req.title || (req.mode === 'save' ? 'Save As' : 'Open'),
			currentFolder,
			...(currentName ? { currentName } : {}),
			...(filters ? { filters } : {}),
		});
	} catch {
		return null;
	}
	if (res.canceled || res.filePaths.length === 0) {
		return null;
	}

	const chosenPosix = res.filePaths[0];
	if (req.mode === 'save') {
		const slash = chosenPosix.lastIndexOf('/');
		const parentDir = slash > 0 ? chosenPosix.slice(0, slash) : '/';
		if (parentDir !== '/' && !(await ntKernel.fs.exists(parentDir))) {
			await ntKernel.fs.mkdir(parentDir, { recursive: true });
		}
	}
	const chosen = ntKernel.objectManager.posixToWindows(chosenPosix);
	scheduleStudioPlaceOpenForSelection(ntKernel, req, chosen, viewportHost);
	return chosen;
}

async function handleWin32BrowseFolder(
	ntKernel: NtKernel,
	req: Win32BrowseFolderRequest,
): Promise<string | null> {
	const { showPortalFileChooser } = await import('../vgtk/platform/xdgPortal');
	let currentFolder = '/home/user';
	if (req.initialDir) {
		try {
			const candidate = ntKernel.objectManager.windowsToPosix(req.initialDir);
			if (await ntKernel.fs.exists(candidate)) {
				const st = await ntKernel.fs.stat(candidate);
				if (st.isDirectory) currentFolder = candidate;
			}
		} catch {
			// fall back to /home/user if initialDir cannot be resolved
		}
	}
	let res;
	try {
		res = await showPortalFileChooser({
			mode: 'select-folder',
			title: req.title || 'Browse For Folder',
			currentFolder,
		});
	} catch {
		return null;
	}
	if (res.canceled || res.filePaths.length === 0) {
		return null;
	}
	return ntKernel.objectManager.posixToWindows(res.filePaths[0]);
}

export type ProfileInboxAppKey =
	| 'notepad'
	| 'calc'
	| 'mspaint'
	| 'wordpad'
	| 'cmd'
	| 'powershell'
	| 'taskmgr'
	| 'regedit'
	| 'explorer'
	| 'winver'
	| 'control'
	| 'snippingtool'
	| 'charmap'
	| 'sndvol'
	| 'dxdiag'
	| 'osk';

interface ProfileInboxAppTemplate {
	exeName: string;
	modernExeName?: string;
	exePath: string;
	title: string;
	modernTitle?: string;
	icon: string;
	width: number;
	height: number;
	minWidth?: number;
	minHeight?: number;
	cwd?: string;
	companionPaths?: readonly string[];
	defaultProfile?: Win32CompatProfile;
	legacyAppId?: string;
	supportsWin11Terminal?: boolean;
}

const PROFILE_INBOX_APPS: Readonly<Record<ProfileInboxAppKey, ProfileInboxAppTemplate>> = {
	notepad: {
		exeName: 'notepad.exe',
		exePath: 'Windows/System32/notepad.exe',
		title: 'Notepad',
		icon: `${WINXP_ICON_BASE_URL}/accessories-text-editor.png`,
		width: 640,
		height: 460,
		legacyAppId: 'win2k-notepad',
	},
	calc: {
		exeName: 'calc.exe',
		exePath: 'Windows/System32/calc.exe',
		title: 'Calculator',
		icon: `${WINXP_ICON_BASE_URL}/accessories-calculator.png`,
		width: 340,
		height: 410,
		minWidth: 260,
		minHeight: 260,
		legacyAppId: 'win2k-calc',
	},
	mspaint: {
		exeName: 'mspaint.exe',
		exePath: 'Windows/System32/mspaint.exe',
		companionPaths: ['WINDOWS/system32/MFC42u.DLL'],
		title: 'Paint',
		icon: `${WINXP_ICON_BASE_URL}/applications-graphics.png`,
		width: 760,
		height: 540,
		legacyAppId: 'winxp-mspaint',
	},
	wordpad: {
		exeName: 'wordpad.exe',
		exePath: 'Program Files/Windows NT/Accessories/wordpad.exe',
		companionPaths: ['WINDOWS/system32/MFC42u.DLL'],
		title: 'WordPad',
		icon: `${WINXP_ICON_BASE_URL}/application-rtf.png`,
		width: 680,
		height: 500,
		cwd: 'C:\\Program Files\\Windows NT\\Accessories',
		legacyAppId: 'winxp-wordpad',
	},
	cmd: {
		exeName: 'cmd.exe',
		exePath: 'Windows/System32/cmd.exe',
		title: 'Command Prompt',
		icon: `${WINXP_ICON_BASE_URL}/utilities-terminal.png`,
		width: 720,
		height: 460,
		cwd: 'C:\\',
		legacyAppId: 'winxp-cmd',
		supportsWin11Terminal: true,
	},
	powershell: {
		exeName: 'powershell.exe',
		exePath: 'Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
		title: 'Windows PowerShell',
		icon: `${WINXP_ICON_BASE_URL}/utilities-terminal.png`,
		width: 760,
		height: 480,
		cwd: 'C:\\',
		defaultProfile: 'win11',
		supportsWin11Terminal: true,
	},
	taskmgr: {
		exeName: 'taskmgr.exe',
		exePath: 'Windows/System32/taskmgr.exe',
		title: 'Task Manager',
		icon: `${WINXP_ICON_BASE_URL}/utilities-system-monitor.png`,
		width: 620,
		height: 540,
		legacyAppId: 'win2k-taskmgr',
	},
	regedit: {
		exeName: 'regedit.exe',
		exePath: 'Windows/regedit.exe',
		title: 'Registry Editor',
		icon: `${WINXP_ICON_BASE_URL}/applications-system.png`,
		width: 700,
		height: 520,
		cwd: 'C:\\Windows',
		legacyAppId: 'win2k-regedit',
	},
	explorer: {
		exeName: 'explorer.exe',
		exePath: 'Windows/explorer.exe',
		title: 'Windows Explorer',
		modernTitle: 'File Explorer',
		icon: `${WINXP_ICON_BASE_URL}/system-file-manager.png`,
		width: 820,
		height: 560,
		legacyAppId: 'winxp-explorer',
	},
	winver: {
		exeName: 'winver.exe',
		exePath: 'Windows/System32/winver.exe',
		title: 'About Windows',
		icon: `${WINXP_ICON_BASE_URL}/dialog-information.png`,
		width: 460,
		height: 360,
		legacyAppId: 'winxp-winver',
	},
	control: {
		exeName: 'control.exe',
		exePath: 'Windows/System32/control.exe',
		title: 'Control Panel',
		icon: `${WINXP_ICON_BASE_URL}/applications-system.png`,
		width: 720,
		height: 520,
		defaultProfile: 'win7',
	},
	snippingtool: {
		exeName: 'SnippingTool.exe',
		exePath: 'Windows/System32/SnippingTool.exe',
		title: 'Snipping Tool',
		icon: `${WINXP_ICON_BASE_URL}/applications-graphics.png`,
		width: 520,
		height: 360,
		defaultProfile: 'win7',
	},
	charmap: {
		exeName: 'charmap.exe',
		exePath: 'Windows/System32/charmap.exe',
		companionPaths: ['WINDOWS/system32/GetUName.dll'],
		title: 'Character Map',
		icon: `${WINXP_ICON_BASE_URL}/accessories-character-map.png`,
		width: 540,
		height: 440,
		legacyAppId: 'winxp-charmap',
	},
	sndvol: {
		exeName: 'sndvol32.exe',
		modernExeName: 'SndVol.exe',
		exePath: 'Windows/System32/SndVol.exe',
		title: 'Volume Control',
		modernTitle: 'Volume Mixer',
		icon: `${WINXP_ICON_BASE_URL}/audio-volume-high.png`,
		width: 480,
		height: 320,
		legacyAppId: 'winxp-sndvol32',
	},
	dxdiag: {
		exeName: 'dxdiag.exe',
		exePath: 'Windows/System32/dxdiag.exe',
		title: 'DirectX Diagnostic Tool',
		icon: `${WINXP_ICON_BASE_URL}/applications-system.png`,
		width: 660,
		height: 480,
		legacyAppId: 'winxp-dxdiag',
	},
	osk: {
		exeName: 'osk.exe',
		exePath: 'Windows/System32/osk.exe',
		title: 'On-Screen Keyboard',
		icon: `${WINXP_ICON_BASE_URL}/applications-system.png`,
		width: 640,
		height: 260,
		legacyAppId: 'winxp-osk',
	},
};

const WIN32_COMMAND_TO_INBOX_KEY: Readonly<Record<string, ProfileInboxAppKey>> = {
	notepad: 'notepad',
	calc: 'calc',
	calculator: 'calc',
	mspaint: 'mspaint',
	paint: 'mspaint',
	pbrush: 'mspaint',
	wordpad: 'wordpad',
	write: 'wordpad',
	cmd: 'cmd',
	powershell: 'powershell',
	pwsh: 'powershell',
	taskmgr: 'taskmgr',
	regedit: 'regedit',
	regedt32: 'regedit',
	explorer: 'explorer',
	winver: 'winver',
	control: 'control',
	snippingtool: 'snippingtool',
	charmap: 'charmap',
	sndvol: 'sndvol',
	sndvol32: 'sndvol',
	dxdiag: 'dxdiag',
	osk: 'osk',
};

const PROFILE_INBOX_ICON_ROLES: Readonly<Record<ProfileInboxAppKey, WindowsEraIconRole>> = {
	notepad: 'notepad',
	calc: 'calc',
	mspaint: 'paint',
	wordpad: 'write',
	cmd: 'terminal',
	powershell: 'terminal',
	taskmgr: 'taskmgr',
	regedit: 'regedit',
	explorer: 'file-manager',
	winver: 'info',
	control: 'control-panel',
	snippingtool: 'paint',
	charmap: 'charmap',
	sndvol: 'volume',
	dxdiag: 'system-tools',
	osk: 'accessories',
};

export function openProfileWin32App(
	api: DesktopAPI,
	key: ProfileInboxAppKey,
	profile: Win32CompatProfile,
	args: readonly string[] = [],
	overrides?: { title?: string; icon?: string; id?: string },
): DesktopWindow {
	// the real control.exe is a launcher stub that exits with code 1 after a few hundred
	// instructions (the "Control Panel exited" error), so every path that would run
	// Windows/System32/control.exe opens the era Control Panel host instead
	if (key === 'control') {
		const route = routeControlArgs(args.join(' '));
		const ctx = createNtUtilityContext(api, profile);
		if (route.kind === 'control-panel') return openNtControlPanel(ctx, route.applet, route.subIndex, route.tab);
		if (route.kind === 'mmc') return openNtMmc(ctx, route.snapIn);
		return openNtAdminTools(ctx);
	}
	const tmpl = PROFILE_INBOX_APPS[key];
	const modern = isModernWin32CompatProfile(profile);
	const exeName = modern && tmpl.modernExeName ? tmpl.modernExeName : tmpl.exeName;
	const exeDir = tmpl.exePath.includes('/')
		? tmpl.exePath.slice(0, tmpl.exePath.lastIndexOf('/') + 1)
		: 'Windows/System32/';
	const useModernTitle =
		tmpl.modernTitle && (profile === 'win81' || profile === 'win10' || profile === 'win11' || (key === 'sndvol' && profile === 'win7'));
	const eraIcon = getWindowsEraIcon(resolveWin32IconEra(profile), PROFILE_INBOX_ICON_ROLES[key]);
	return openEmulatedWin2kApp(
		resolveWin32HostApi(api),
		{
			id: overrides?.id ?? `${profile}-${key}`,
			title: overrides?.title ?? (useModernTitle ? tmpl.modernTitle! : tmpl.title),
			exePath: `${exeDir}${exeName}`,
			companionPaths: tmpl.companionPaths,
			source: profile === 'win2k' || profile === 'winnt4' ? 'win2k' : 'winxp',
			icon: overrides?.icon ?? eraIcon,
			width: tmpl.width,
			height: tmpl.height,
			minWidth: tmpl.minWidth,
			minHeight: tmpl.minHeight,
			cwd: tmpl.cwd,
			consoleStyle: tmpl.supportsWin11Terminal && profile === 'win11' ? 'win11-terminal' : undefined,
			compatProfile: profile,
		},
		args,
	);
}

const WIN32_COMMAND_ALIASES: Readonly<Record<string, string>> = {
	notepad: 'win2k-notepad',
	calc: 'win2k-calc',
	calculator: 'win2k-calc',
	mspaint: 'winxp-mspaint',
	paint: 'winxp-mspaint',
	wordpad: 'winxp-wordpad',
	write: 'winxp-wordpad',
	taskmgr: 'win2k-taskmgr',
	regedit: 'win2k-regedit',
	charmap: 'winxp-charmap',
	sndvol32: 'winxp-sndvol32',
	sndvol: 'winxp-sndvol32',
	winver: 'winxp-winver',
	mplay32: 'winxp-mplay32',
	wmplayer: 'winxp-mplay32',
	osk: 'winxp-osk',
	clipbrd: 'winxp-clipbrd',
	dxdiag: 'winxp-dxdiag',
	winmine: 'win2k-winmine',
	minesweeper: 'win2k-winmine',
	sol: 'win2k-sol',
	solitaire: 'win2k-sol',
	freecell: 'win2k-freecell',
	spider: 'winxp-spider',
	mshearts: 'winxp-mshearts',
	hearts: 'winxp-mshearts',
	pinball: 'winxp-pinball',
	doom: 'game-doom-win32',
	explorer: 'winxp-explorer',
	control: 'settings-manager',
	'control.exe': 'settings-manager',
	powershell: 'win11-powershell',
	'powershell.exe': 'win11-powershell',
	snippingtool: 'win7-snippingtool',
	'snippingtool.exe': 'win7-snippingtool',
	mstsc: 'remmina',
	'mstsc.exe': 'remmina',
	'ms-settings:': 'settings-manager',
	supermium: 'winxp-supermium',
	chrome: 'winxp-supermium',
	chromium: 'winxp-supermium',
	cmd: 'winxp-cmd',
	command: 'vapp-dos-command',
	'command.com': 'vapp-dos-command',
	blender: 'vapp-blender-204',
	'blender160': 'vapp-blender-160',
	skifree: 'vapp-skifree',
	ski32: 'vapp-skifree',
	progman: 'win32-progman',
	gimp: 'vapp-gimp',
	audacity: 'vapp-audacity',
	cavestory: 'vapp-cavestory',
	doukutsu: 'vapp-cavestory',
	vlc: 'vapp-vlc',
	winamp: 'vapp-winamp',
	notepadpp: 'vapp-notepadpp',
	'notepad++': 'vapp-notepadpp',
	inkscape: 'vapp-inkscape',
	povray: 'vapp-povray',
	hover: 'vapp-hover',
	winrar: 'vapp-winrar',
	everything: 'vapp-everything',
	foxit: 'vapp-foxit',
	idafree: 'vapp-idafree',
	milkytracker: 'vapp-milkytracker',
	nethack: 'vapp-nethack',
	freeciv: 'vapp-freeciv',
	xaos: 'vapp-xaos',
	moviemaker: 'vapp-moviemaker',
	retrozilla: 'vapp-retrozilla',
	terminal: 'terminal',
	bash: 'terminal',
	sh: 'terminal',
	browser: 'browser',
	vibebrowser: 'browser',
	files: 'file-manager',
	thunar: 'file-manager',
	settings: 'settings',
	vscode: 'vscode',
	code: 'vscode',
	vibedos: 'vibedos-emulator',
	vibebox: 'vibedos-emulator',
	v86: 'vibedos-emulator',
	java: 'vibedos-java',
	javaw: 'vibedos-java',
	minecraft: 'game-minecraft-1122',
};

interface PortableDirectLaunchSpec {
	appId: string;
	osId: string;
	versionId?: string;
	title: string;
}

const PORTABLE_DIRECT_LAUNCH_MAP: Readonly<Record<string, PortableDirectLaunchSpec>> = {
	bowep: { appId: 'bowep', osId: 'win30', versionId: 'win30', title: 'Best of Windows Entertainment Pack' },
	'microsoft-games': { appId: 'microsoft-games', osId: 'win95', versionId: 'win95', title: 'Microsoft Games' },
	'msn-gaming-zone': { appId: 'msn-gaming-zone', osId: 'winme', versionId: 'winme', title: 'MSN Gaming Zone' },
	'dos-games': { appId: 'dos-games', osId: 'msdos', versionId: 'msdos', title: 'DOS Games & Demos' },
	skifree: { appId: 'skifree', osId: 'win31', versionId: 'win32-freeware', title: 'SkiFree' },
	hover: { appId: 'hover', osId: 'win95', versionId: 'win95', title: 'Hover!' },
	cavestory: { appId: 'cavestory', osId: 'win2k', versionId: 'win2k', title: 'Cave Story' },
	freeciv: { appId: 'freeciv', osId: 'win2k', versionId: 'win2k-2.1.11', title: 'Freeciv' },
	nethack: { appId: 'nethack', osId: 'win2k', versionId: 'win2k', title: 'NetHack' },
	'dev-cpp': { appId: 'dev-cpp', osId: 'win2k', versionId: 'win2k', title: 'Dev-C++' },
	devcpp: { appId: 'dev-cpp', osId: 'win2k', versionId: 'win2k', title: 'Dev-C++' },
	fasm: { appId: 'fasm', osId: 'win95', versionId: 'win95-17332', title: 'flat assembler (FASM)' },
	hypertrm: { appId: 'hypertrm', osId: 'win2k', versionId: 'win2k', title: 'HyperTerminal' },
	'internet-explorer': { appId: 'internet-explorer', osId: 'win2k', versionId: 'win2k', title: 'Internet Explorer' },
	kmforwin2k: { appId: 'kmforwin2k', osId: 'win2k', versionId: 'win2k', title: 'K-Meleon' },
	kmeleon: { appId: 'kmforwin2k', osId: 'win2k', versionId: 'win2k', title: 'K-Meleon' },
	lynx: { appId: 'lynx', osId: 'win2k', versionId: 'win2k', title: 'Lynx Browser' },
	'outlook-express': { appId: 'outlook-express', osId: 'win2k', versionId: 'win2k', title: 'Outlook Express' },
	sndrec32: { appId: 'sndrec32', osId: 'win2k', versionId: 'win2k', title: 'Sound Recorder' },
	'windows-media-player': { appId: 'windows-media-player', osId: 'winxp', versionId: 'winxp', title: 'Windows Media Player' },
	'movie-maker': { appId: 'movie-maker', osId: 'winxp', versionId: 'winxp', title: 'Windows Movie Maker' },
	winzip: { appId: 'winzip', osId: 'win2k', versionId: 'win2k', title: 'WinZip' },
	python: { appId: 'python', osId: 'win2k', versionId: 'win2k', title: 'Python 2.0' },
	borland: { appId: 'borland', osId: 'win2k', versionId: 'win2k', title: 'Borland Development Suite' },
	jasspa: { appId: 'jasspa', osId: 'win2k', versionId: 'win2k', title: 'JASSPA MicroEmacs' },
	'microsoft-office': { appId: 'microsoft-office', osId: 'winme', versionId: 'winme', title: 'Microsoft Office' },
	cinebench: { appId: 'cinebench', osId: 'win2k', versionId: 'win2k-2000', title: 'Cinebench 2000' },
	madonion: { appId: 'madonion', osId: 'win2k', versionId: 'win2k', title: 'MadOnion 3DMark' },
	superpi: { appId: 'superpi', osId: 'win95', versionId: 'win95', title: 'Super PI' },
	inferno: { appId: 'inferno', osId: 'win2k', versionId: 'win2k', title: 'Inferno OS' },
	pce: { appId: 'pce', osId: 'win2k', versionId: 'win2k', title: 'PCE Emulator' },
	picoxt: { appId: 'picoxt', osId: 'win2k', versionId: 'win2k', title: 'PicoXT' },
	atomicftp: { appId: 'atomicftp', osId: 'win2k', versionId: 'win2k', title: 'AtomicFTP' },
	atomicweb: { appId: 'atomicweb', osId: 'win2k', versionId: 'win2k', title: 'AtomicWeb' },
	actor: { appId: 'actor', osId: 'win30', versionId: 'win30', title: 'Actor for Windows' },
	devstudio: { appId: 'devstudio', osId: 'winme', versionId: 'winme', title: 'Microsoft DevStudio' },
	vbados: { appId: 'vbados', osId: 'win95', versionId: 'win95', title: 'VBA DOS' },
	vfp: { appId: 'vfp', osId: 'winnt351', versionId: 'winnt351', title: 'Visual FoxPro' },
	'frontpage-express': { appId: 'frontpage-express', osId: 'win95', versionId: 'win95', title: 'Microsoft FrontPage Express' },
	messenger: { appId: 'messenger', osId: 'winme', versionId: 'winme', title: 'MSN Messenger' },
	'microsoft-chat': { appId: 'microsoft-chat', osId: 'win98', versionId: 'win98', title: 'Microsoft Chat' },
	netmeeting: { appId: 'netmeeting', osId: 'win2k', versionId: 'win2k', title: 'Microsoft NetMeeting' },
	'online-services': { appId: 'online-services', osId: 'win98', versionId: 'win98', title: 'Online Services' },
	websvr: { appId: 'websvr', osId: 'winme', versionId: 'winme', title: 'Personal Web Server' },
	'windows-mail': { appId: 'windows-mail', osId: 'win7', versionId: 'win7', title: 'Windows Mail' },
	'windows-messaging': { appId: 'windows-messaging', osId: 'win95', versionId: 'win95', title: 'Windows Messaging' },
	netshow: { appId: 'netshow', osId: 'win95', versionId: 'win95', title: 'Microsoft NetShow' },
	real: { appId: 'real', osId: 'win95', versionId: 'win95', title: 'RealPlayer' },
	'windows-photo-viewer': { appId: 'windows-photo-viewer', osId: 'win7', versionId: 'win7', title: 'Windows Photo Viewer' },
	hashtab: { appId: 'hashtab', osId: 'win7', versionId: 'win7', title: 'HashTab Shell Extension' },
	hpsw: { appId: 'hpsw', osId: 'win2k', versionId: 'win2k', title: 'HP Software' },
	'windows-sidebar': { appId: 'windows-sidebar', osId: 'win7', versionId: 'win7', title: 'Windows Sidebar' },
	plus: { appId: 'plus', osId: 'win98', versionId: 'win98', title: 'Microsoft Plus!' },
	'dos-shell': { appId: 'dos-shell', osId: 'msdos', versionId: 'msdos', title: 'COMMAND.COM (DOS Shell)' },
	blender: { appId: 'blender', osId: 'win2k', versionId: 'win2k-2.04', title: 'Blender 2.04' },
	blender160: { appId: 'blender', osId: 'win2k', versionId: 'win2k-1.60', title: 'Blender 1.60' },
	gimp: { appId: 'gimp', osId: 'win2k', versionId: 'win2k-2.0', title: 'GIMP 2.0' },
	audacity: { appId: 'audacity', osId: 'win2k', versionId: 'win2k', title: 'Audacity' },
	vlc: { appId: 'vlc', osId: 'win2k', versionId: 'win2k', title: 'VLC Media Player' },
	winamp: { appId: 'winamp', osId: 'win2k', versionId: 'win2k', title: 'Winamp' },
	notepadpp: { appId: 'notepadpp', osId: 'win2k', versionId: 'win2k', title: 'Notepad++' },
	inkscape: { appId: 'inkscape', osId: 'win2k', versionId: 'win2k', title: 'Inkscape' },
	povray: { appId: 'povray', osId: 'win95', versionId: 'win95-3.5', title: 'POV-Ray 3.5' },
	winrar: { appId: 'winrar', osId: 'win7', versionId: 'win7', title: 'WinRAR' },
	everything: { appId: 'everything', osId: 'win7', versionId: 'win7', title: 'Everything Search' },
	foxit: { appId: 'foxit', osId: 'win7', versionId: 'win7', title: 'Foxit Reader' },
	idafree: { appId: 'idafree', osId: 'win2k', versionId: 'win2k', title: 'IDA Free' },
	milkytracker: { appId: 'milkytracker', osId: 'win2k', versionId: 'win2k', title: 'MilkyTracker' },
	xaos: { appId: 'xaos', osId: 'win2k', versionId: 'win2k-3.1', title: 'XaoS' },
	retrozilla: { appId: 'retrozilla', osId: 'win2k', versionId: 'win2k', title: 'RetroZilla' },
};

const RUN_DIALOG_SUGGESTIONS: readonly string[] = [
	'notepad',
	'calc',
	'mspaint',
	'wordpad',
	'cmd',
	'powershell',
	'explorer',
	'taskmgr',
	'regedit',
	'control',
	'snippingtool',
	'winver',
	'ms-settings:',
	'mstsc',
	'dxdiag',
	'doom',
	'supermium',
	'winmine',
	'sol',
	'pinball',
];

function splitCommandLine(raw: string): { target: string; args: string[] } {
	const trimmed = raw.trim();
	if (!trimmed) return { target: '', args: [] };
	const tokens: string[] = [];
	let cur = '';
	let inQuote = false;
	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i];
		if (ch === '"') {
			inQuote = !inQuote;
		} else if (!inQuote && /\s/.test(ch)) {
			if (cur.length > 0) {
				tokens.push(cur);
				cur = '';
			}
		} else {
			cur += ch;
		}
	}
	if (cur.length > 0) tokens.push(cur);
	return { target: tokens[0] ?? '', args: tokens.slice(1) };
}

const ntUtilityKernels = new Map<string, Promise<NtKernel>>();

function ntUtilityKernelFor(profile: Win32CompatProfile | undefined): Promise<NtKernel> {
	const key = profile ?? 'default';
	let pending = ntUtilityKernels.get(key);
	if (!pending) {
		pending = getKernel().then((vibeKernel) => initNtKernelForProfile(vibeKernel.fs, profile));
		// a failed init must not stick: the next utility window retries
		pending.catch(() => ntUtilityKernels.delete(key));
		ntUtilityKernels.set(key, pending);
	}
	return pending;
}

// captures the session the request came from, since the utility windows call back
// (cmd's start, rundll32 url.dll) after the session's synchronous launch scope has ended
function createNtUtilityContext(api: DesktopAPI, profile: Win32CompatProfile | undefined): NtUtilityContext {
	const sessionApi = activeWin32SessionDesktopApi;
	const sessionEra = activeWin32SessionEra;
	const era = resolveWin32IconEra(profile);
	const hostApi = resolveWin32HostApi(api);
	const relaunch = (command: string, parameters = ''): boolean => {
		const run = (): boolean =>
			profile
				? withWin32CompatProfile(profile, () => launchWin32Command(api, command, parameters, profile))
				: launchWin32Command(api, command, parameters);
		return sessionApi && sessionEra ? withWin32SessionDesktopApi(sessionApi, sessionEra, run) : run();
	};
	return {
		api: hostApi,
		era,
		profileKey: profile ?? era,
		getNtKernel: () => ntUtilityKernelFor(profile),
		launch: relaunch,
		openUrl: (url) => api.openBrowser(url),
	};
}

// a .msi opened from Thunar or a mounted VM disk, outside any Windows session
export function openNtMsiInstaller(
	api: DesktopAPI,
	source: NtMsiPackageSource,
	profile?: Win32CompatProfile,
): DesktopWindow {
	return openNtMsiPackage(createNtUtilityContext(api, profile ?? getActiveWin32CompatOverride()), source);
}

// the folder an explorer.exe command line asks for (/e, /n, /root, /select switches
// dropped), null for none; shell namespace CLSIDs other than a path open the C: drive
function explorerFolderArgument(commandArgs: string): string | null {
	const parts = commandArgs
		.split(',')
		.map((p) => p.trim().replace(/^"|"$/g, ''))
		.filter((p) => p && !/^\/(e|n|root|select|separate|idlist)$/i.test(p));
	const path = parts.find((p) => /^[a-z]:/i.test(p) || p.startsWith('::'));
	if (path === undefined) return parts.length > 0 && !parts[0].startsWith('/') ? parts[0] : null;
	return path.startsWith('::') ? 'C:\\' : path;
}

function explorerFolderToPrefixPath(profile: Win32CompatProfile, winPath: string): string {
	const m = /^([a-z]):\\?(.*)$/i.exec(winPath.trim());
	const root = getPrefixPath(profile);
	if (!m) return `${root}/drive_c`;
	const rest = m[2].replace(/\\+/g, '/').replace(/\/+$/, '');
	return `${root}/drive_${m[1].toLowerCase()}${rest ? `/${rest}` : ''}`;
}

export interface ActiveWin32AppInstance {
	readonly appId: string;
	focus(): void;
	// Returns true only when the URI was actually delivered to the running guest process.
	deliverProtocolUri?: (uri: string) => boolean;
}

const activeWin32AppInstances = new Map<string, Set<ActiveWin32AppInstance>>();

export function registerActiveWin32AppInstance(instance: ActiveWin32AppInstance): () => void {
	let bucket = activeWin32AppInstances.get(instance.appId);
	if (!bucket) {
		bucket = new Set();
		activeWin32AppInstances.set(instance.appId, bucket);
	}
	bucket.add(instance);
	return () => {
		const cur = activeWin32AppInstances.get(instance.appId);
		if (!cur) return;
		cur.delete(instance);
		if (cur.size === 0) activeWin32AppInstances.delete(instance.appId);
	};
}

export function matchWin32ProtocolApp(
	rawCommand: string,
): { appId: 'roblox-studio' | 'roblox-player'; uri: string } | null {
	const trimmed = rawCommand.trim();
	if (!trimmed) return null;
	const unquoted =
		trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
			? trimmed.slice(1, -1).trim()
			: trimmed;
	if (/^roblox-studio-auth(?:-in)?:\/+/i.test(unquoted) || /^roblox-studio:\/+/i.test(unquoted)) {
		return { appId: 'roblox-studio', uri: unquoted };
	}
	if (/^roblox-player:\/+/i.test(unquoted)) {
		return { appId: 'roblox-player', uri: unquoted };
	}
	return null;
}

export function dispatchWin32ProtocolUri(
	rawCommand: string,
	openApp: (appId: string, args: readonly string[]) => boolean = openVibeosApp,
): boolean {
	const match = matchWin32ProtocolApp(rawCommand);
	if (!match) return false;
	const running = activeWin32AppInstances.get(match.appId);
	if (running && running.size > 0) {
		const instances = [...running];
		for (let i = instances.length - 1; i >= 0; i--) {
			const inst = instances[i];
			if (inst.deliverProtocolUri && inst.deliverProtocolUri(match.uri)) {
				inst.focus();
				return true;
			}
		}
		// Avoid spawning a duplicate process that does not hold the running instance's PKCE state.
		instances[instances.length - 1].focus();
		console.warn(
			'[win32] cannot deliver protocol URI to running %s: no cross-process QLocalServer/named-pipe IPC handler is wired yet',
			match.appId,
		);
		return false;
	}
	return openApp(match.appId, [match.uri]);
}

export function launchWin32Command(
	api: DesktopAPI,
	rawCommand: string,
	rawParameters = '',
	explicitProfile?: Win32CompatProfile,
): boolean {
	const trimmed = rawCommand.trim();
	if (!trimmed) return false;
	const unquoted =
		trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
			? trimmed.slice(1, -1).trim()
			: trimmed;
	if (/^https?:\/\//i.test(unquoted)) {
		api.openBrowser(unquoted);
		return true;
	}
	const protocolMatch = matchWin32ProtocolApp(unquoted);
	if (protocolMatch) {
		return dispatchWin32ProtocolUri(unquoted);
	}
	if (/^ms-settings:/i.test(unquoted)) {
		return openVibeosApp('settings-manager') || openVibeosApp('settings');
	}

	const parsed = splitCommandLine(trimmed);
	const extraArgs = rawParameters.trim() ? splitCommandLine(rawParameters) : null;
	const args = extraArgs ? [extraArgs.target, ...extraArgs.args].filter(Boolean) : parsed.args;
	const target = parsed.target;
	if (!target) return false;

	const effectiveProfile = explicitProfile ?? getActiveWin32CompatOverride();

	// control.exe, rundll32, cmd.exe, msiexec and the MMC snap-ins run on the TS NT utility
	// hosts inside a Windows session; outside one only .msi packages do, so XFCE keeps its own
	// settings manager for "control"
	const ntRoute = routeNtUtilityCommand(trimmed, rawParameters, {
		windowsSession: effectiveProfile !== undefined || activeWin32SessionDesktopApi !== undefined,
	});
	if (ntRoute) {
		return openNtUtilityRoute(createNtUtilityContext(api, effectiveProfile), ntRoute);
	}

	const rawBase = basenameOf(target).toLowerCase();
	const base = rawBase.replace(/\.exe$/i, '');

	if (base === 'catalog') {
		const initialFolder = args.join(' ').trim() || undefined;
		openPortableAppCatalog(api, {
			compatProfile: effectiveProfile,
			preferredOsId: effectiveProfile,
			initialFolder,
		});
		return true;
	}

	// Recognize Explorer Control Panel shell CLSIDs (e.g. from control.exe ShellExecuteExW).
	if (base === 'explorer') {
		const joinedArgs = `${rawParameters} ${args.join(' ')}`;
		if (/\{21ec2020-3aea-1069-a2dd-08002b30309d\}|\{26ee0668-a00a-44d7-9371-beb064c98683\}/i.test(joinedArgs)) {
			return openVibeosApp('settings-manager') || openVibeosApp('settings');
		}
		// a lone explorer.exe always makes itself the shell (Progman plus Shell_TrayWnd), so
		// running it inside an app window showed a "Program Manager" text list and a titled
		// taskbar; with no folder and no running session it starts the desktop session, and
		// a folder request opens that folder of the profile's prefix
		const profile = effectiveProfile ?? 'winxp';
		const folder = explorerFolderArgument(joinedArgs);
		if (folder && /(?:^|[\\/])(?:microsoft games|games)[\\/]*$/i.test(folder.trim())) {
			openPortableAppCatalog(api, {
				compatProfile: profile,
				preferredOsId: profile,
				initialFolder: 'Games',
			});
			return true;
		}
		if (folder === null && activeWin32SessionDesktopApi === undefined) {
			openRealExplorerDesktop(api, profile, getWindowsEraIcon(resolveWin32IconEra(profile), 'computer'));
			return true;
		}
		const posix = explorerFolderToPrefixPath(profile, folder ?? 'C:\\');
		void import('./fileManager').then(({ openFileManager }) => openFileManager(api, posix));
		return true;
	}

	const inboxKey = WIN32_COMMAND_TO_INBOX_KEY[rawBase] ?? WIN32_COMMAND_TO_INBOX_KEY[base];

	// outside a Windows session "control" is the XFCE settings manager (WIN32_COMMAND_ALIASES)
	if (inboxKey && !(inboxKey === 'control' && !effectiveProfile)) {
		const tmpl = PROFILE_INBOX_APPS[inboxKey];
		if (isModernWin32CompatProfile(effectiveProfile) || !tmpl.legacyAppId) {
			const launchProfile = effectiveProfile ?? tmpl.defaultProfile ?? 'win10';
			openProfileWin32App(api, inboxKey, launchProfile, args);
			return true;
		}
		if (effectiveProfile && tmpl.legacyAppId) {
			const launched = withWin32CompatProfile(effectiveProfile, () =>
				openVibeosApp(tmpl.legacyAppId!, args),
			);
			if (launched) return true;
		}
	}

	const mappedId = WIN32_COMMAND_ALIASES[rawBase] ?? WIN32_COMMAND_ALIASES[base];
	if (mappedId === 'vibedos-emulator') {
		api.openEmulator(args[0]);
		return true;
	}
	if (mappedId === 'winxp-supermium') {
		openSupermiumWin32App(api, args);
		return true;
	}
	if (mappedId) {
		const launched = effectiveProfile
			? withWin32CompatProfile(effectiveProfile, () => openVibeosApp(mappedId, args))
			: openVibeosApp(mappedId, args);
		if (launched) return true;
	}

	if (/^www\./i.test(trimmed) || (!/\s/.test(trimmed) && /\.(com|org|net|io|dev|edu|gov)(\/|$)/i.test(trimmed))) {
		api.openBrowser(`https://${trimmed}`);
		return true;
	}

	if (openVibeosApp(base, args)) {
		return true;
	}
	const portableSpec = PORTABLE_DIRECT_LAUNCH_MAP[base] ?? PORTABLE_DIRECT_LAUNCH_MAP[rawBase];
	if (portableSpec) {
		openPortableVapp(api, portableSpec.appId, {
			osId: portableSpec.osId,
			versionId: portableSpec.versionId,
			compatProfile: effectiveProfile,
			title: portableSpec.title,
			args,
		});
		return true;
	}
	return false;
}

export function isRobloxOAuthAuthorizeUrl(rawUrl: string): boolean {
	const trimmed = rawUrl.trim().replace(/^"(.*)"$/, '$1').trim();
	return /^https?:\/\/(?:[a-z0-9-]+\.)?roblox\.int\.eli\.gift\/oauth\/v1\/authorize(?:\?|$|#)/i.test(trimmed);
}

export async function runRobloxOAuthAuthorizeFlow(
	rawUrl: string,
	options: {
		fetchNoRedirect?: (url: string, signal?: AbortSignal) => Promise<Response>;
		dispatchProtocolUri?: (uri: string) => boolean;
		onFallbackOpen?: (url: string) => void;
		signal?: AbortSignal;
	} = {},
): Promise<{ ok: boolean; callbackUri?: string; status?: number; error?: string }> {
	const url = rawUrl.trim().replace(/^"(.*)"$/, '$1').trim();
	if (!isRobloxOAuthAuthorizeUrl(url)) {
		return { ok: false, error: 'not-roblox-oauth-url' };
	}
	const dispatch = options.dispatchProtocolUri ?? ((uri: string) => dispatchWin32ProtocolUri(uri));
	const tryDeliverLocation = (status: number, location: string): { ok: boolean; callbackUri?: string; status?: number; error?: string } => {
		const trimmedLoc = location.trim();
		if (trimmedLoc && matchWin32ProtocolApp(trimmedLoc)) {
			const delivered = dispatch(trimmedLoc);
			if (delivered) {
				console.info('[win32] delivered Roblox OAuth callback (%d -> %s)', status, trimmedLoc.split('?')[0]);
				return { ok: true, callbackUri: trimmedLoc, status };
			}
			return { ok: false, callbackUri: trimmedLoc, status, error: 'pipe-delivery-failed' };
		}
		return {
			ok: false,
			status,
			error: trimmedLoc ? `unexpected-location:${trimmedLoc}` : 'missing-location',
		};
	};
	// stompFetch follows redirects. Studio needs the original Location, including
	// on empty redirects whose transport body may not support getReader().
	const request = (target: string, init: Parameters<typeof transportFetch>[2]) =>
		transportFetch(async () => (await getStompController()).transport, target, init);
	const readLocation = async (res: Response): Promise<string> => {
		const header = res.headers.get('location')?.trim();
		if (res.ok && !header) {
			const body = await res.json().catch(() => null);
			return typeof body?.location === 'string' ? body.location.trim() : '';
		}
		void res.body?.cancel().catch(() => {});
		return res.status < 400 ? header ?? '' : '';
	};
	try {
		options.signal?.throwIfAborted();
		if (!options.fetchNoRedirect) {
			const parsed = new URL(url);
			const authzUrl = `${parsed.origin}/oauth/v1/authorizations`;
			const post = {
				method: 'POST',
				headers: { 'Content-Type': 'text/plain' },
				body: JSON.stringify(Object.fromEntries(parsed.searchParams)),
			};
			for (const send of [
				() => fetch(authzUrl, { ...post, credentials: 'include', signal: options.signal, redirect: 'manual' }),
				() => request(authzUrl, post),
			]) {
				let res: Response;
				let location: string;
				try {
					res = await send();
					location = await readLocation(res);
				} catch (err) {
					if (options.signal?.aborted || isAbortError(err)) throw err;
					continue;
				}
				options.signal?.throwIfAborted();
				if (location) return tryDeliverLocation(res.status, location);
				if (res.ok) break;
			}
		}
		const res = options.fetchNoRedirect
			? await options.fetchNoRedirect(url, options.signal)
			: await request(url, { method: 'GET' });
		const location = await readLocation(res);
		options.signal?.throwIfAborted();
		if (location || (res.status >= 300 && res.status < 400)) {
			return tryDeliverLocation(res.status, location);
		}
		options.onFallbackOpen?.(url);
		return { ok: false, status: res.status, error: `unexpected-status:${res.status}` };
	} catch (err) {
		if (options.signal?.aborted || isAbortError(err)) {
			return { ok: false, error: 'aborted' };
		}
		const message = err instanceof Error ? err.message : String(err);
		console.warn('[win32] Roblox OAuth authorize request failed, falling back to browser:', message);
		options.onFallbackOpen?.(url);
		return { ok: false, error: message };
	}
}

function handleWin32ShellExecute(
	api: DesktopAPI,
	req: Win32ShellExecuteRequest,
	compatProfile?: Win32CompatProfile,
	signal?: AbortSignal,
): boolean {
	if (!req.file.trim()) return false;
	const target = req.file.trim().replace(/^"(.*)"$/, '$1').trim();
	if (isRobloxOAuthAuthorizeUrl(target) && activeWin32AppInstances.get('roblox-studio')?.size) {
		void runRobloxOAuthAuthorizeFlow(target, {
			signal,
			onFallbackOpen: (url) => api.openBrowser(url),
		});
		return true;
	}
	return launchWin32Command(api, req.file, req.parameters, compatProfile ?? getActiveWin32CompatOverride());
}

function openWin32RunDialog(
	api: DesktopAPI,
	ntKernel: NtKernel,
	req: Win32RunFileDialogRequest,
	parentWin?: DesktopWindow,
	osProfile?: Win32CompatProfile,
): Promise<string | null> {
	const resolvedProfile = osProfile ?? getActiveWin32CompatOverride();
	const palette = getWin32DialogPalette(resolvedProfile);
	return new Promise<string | null>((resolve) => {
		let settled = false;
		const finish = (value: string | null): void => {
			if (settled) return;
			settled = true;
			resolve(value);
		};

		const runIconUrl = getWindowsEraIcon(resolveWin32IconEra(resolvedProfile), 'run');
		const dlgWin = resolveWin32HostApi(api).openWindow({
			title: req.title || 'Run',
			appId: 'win32-run-dialog',
			icon: runIconUrl,
			width: 396,
			height: 184,
			minWidth: 340,
			minHeight: 168,
			position: 'center',
			resizable: false,
			render: (win: DesktopWindow) => {
				const root = document.createElement('div');
				root.className = 'vo-app-root vo-win32-run-dialog';
				root.style.width = '100%';
				root.style.height = '100%';
				root.style.display = 'flex';
				root.style.flexDirection = 'column';
				root.style.background = palette.bg;
				root.style.color = palette.text;
				root.style.fontFamily = palette.fontFamily;
				root.style.fontSize = palette.fontSize;
				root.style.boxSizing = 'border-box';
				root.style.padding = '12px 14px 10px 14px';
				root.style.gap = '10px';

				const header = document.createElement('div');
				header.style.display = 'flex';
				header.style.alignItems = 'flex-start';
				header.style.gap = '12px';

				const iconImg = document.createElement('img');
				iconImg.src = runIconUrl;
				iconImg.alt = '';
				iconImg.width = 32;
				iconImg.height = 32;
				iconImg.style.flexShrink = '0';

				const promptEl = document.createElement('div');
				promptEl.style.lineHeight = '1.35';
				promptEl.textContent =
					req.prompt ||
					'Type the name of a program, folder, document, or Internet resource, and Windows will open it for you.';
				header.append(iconImg, promptEl);

				const inputRow = document.createElement('div');
				inputRow.style.display = 'flex';
				inputRow.style.alignItems = 'center';
				inputRow.style.gap = '8px';

				const label = document.createElement('label');
				label.textContent = 'Open:';
				label.style.minWidth = '38px';

				const listId = `vo-win32-run-list-${Date.now()}`;
				const datalist = document.createElement('datalist');
				datalist.id = listId;
				for (const item of RUN_DIALOG_SUGGESTIONS) {
					const opt = document.createElement('option');
					opt.value = item;
					datalist.appendChild(opt);
				}

				const input = document.createElement('input');
				input.type = 'text';
				input.setAttribute('list', listId);
				input.placeholder = 'notepad, calc, cmd, powershell, explorer...';
				input.style.flex = '1';
				input.style.height = '24px';
				input.style.padding = '0 6px';
				input.style.border = `1px solid ${palette.border}`;
				input.style.borderRadius = palette.radius;
				input.style.background = palette.surface;
				input.style.color = palette.text;
				input.style.fontFamily = palette.fontFamily;
				input.style.fontSize = palette.fontSize;
				input.style.boxSizing = 'border-box';
				inputRow.append(label, input, datalist);

				const errorEl = document.createElement('div');
				errorEl.style.color = '#a40000';
				errorEl.style.minHeight = '14px';
				errorEl.style.fontSize = palette.fontSize;

				const footer = document.createElement('div');
				footer.style.display = 'flex';
				footer.style.justifyContent = 'flex-end';
				footer.style.alignItems = 'center';
				footer.style.gap = '8px';
				footer.style.marginTop = 'auto';

				const submit = (): void => {
					const value = input.value.trim();
					if (!value) {
						errorEl.textContent = 'Enter the name of a program or URL to open.';
						input.focus();
						return;
					}
					const launched = resolvedProfile
						? withWin32CompatProfile(resolvedProfile, () =>
								launchWin32Command(api, value, '', resolvedProfile),
							)
						: launchWin32Command(api, value);
					if (launched) {
						finish(value);
						win.close();
					} else {
						errorEl.textContent = `Windows cannot find '${value}'. Make sure you typed the name correctly.`;
						input.focus();
						input.select();
					}
				};

				const okBtn = makeWin32DialogButton('OK', palette, true);
				okBtn.addEventListener('click', submit);

				const cancelBtn = makeWin32DialogButton('Cancel', palette);
				cancelBtn.addEventListener('click', () => {
					finish(null);
					win.close();
				});

				const browseBtn = makeWin32DialogButton('Browse...', palette);
				browseBtn.addEventListener('click', () => {
					void (async () => {
						const chosen = await handleWin32FileDialog(ntKernel, {
							mode: 'open',
							title: 'Browse',
							filters: [
								{ name: 'Programs', patterns: ['*.exe', '*.com', '*.bat'] },
								{ name: 'All Files', patterns: ['*'] },
							],
							defaultFile: '',
							defaultExt: '',
							initialDir: req.workingDir || '',
						});
						if (chosen) {
							input.value = chosen;
							errorEl.textContent = '';
							input.focus();
						}
					})();
				});

				const onKeyDown = (ev: KeyboardEvent): void => {
					if (ev.key === 'Enter') {
						ev.preventDefault();
						ev.stopPropagation();
						submit();
					} else if (ev.key === 'Escape') {
						ev.preventDefault();
						ev.stopPropagation();
						finish(null);
						win.close();
					}
				};
				root.addEventListener('keydown', onKeyDown);

				footer.append(okBtn, cancelBtn, browseBtn);
				root.append(header, inputRow, errorEl, footer);
				win.content.replaceChildren(root);

				queueMicrotask(() => {
					input.focus();
				});

				return () => {
					root.removeEventListener('keydown', onKeyDown);
					finish(null);
				};
			},
		});
		if (parentWin) {
			dlgWin.setTransientFor(parentWin);
		}
	});
}

interface Win32DialogPalette {
	bg: string;
	surface: string;
	text: string;
	border: string;
	accent: string;
	accentText: string;
	fontFamily: string;
	fontSize: string;
	radius: string;
	btnBg: string;
	btnBorder: string;
	primaryBg: string;
	primaryText: string;
	primaryBorder: string;
}

function getWin32DialogPalette(osProfile?: Win32CompatProfile): Win32DialogPalette {
	switch (osProfile) {
		case 'win11':
			return {
				bg: '#f3f3f3',
				surface: '#ffffff',
				text: '#1a1a1a',
				border: '#d1d1d1',
				accent: '#0067c0',
				accentText: '#ffffff',
				fontFamily: '"Segoe UI", "Noto Sans", sans-serif',
				fontSize: '12px',
				radius: '4px',
				btnBg: '#fbfbfb',
				btnBorder: '1px solid #d1d1d1',
				primaryBg: '#0067c0',
				primaryText: '#ffffff',
				primaryBorder: '1px solid #005a9e',
			};
		case 'win10':
		case 'win81':
			return {
				bg: '#f0f0f0',
				surface: '#ffffff',
				text: '#000000',
				border: '#adadad',
				accent: '#0078d7',
				accentText: '#ffffff',
				fontFamily: '"Segoe UI", "Noto Sans", sans-serif',
				fontSize: '12px',
				radius: '0px',
				btnBg: '#e1e1e1',
				btnBorder: '1px solid #adadad',
				primaryBg: '#e1e1e1',
				primaryText: '#000000',
				primaryBorder: '2px solid #0078d7',
			};
		case 'win7':
			return {
				bg: '#f0f0f0',
				surface: '#ffffff',
				text: '#000000',
				border: '#828790',
				accent: '#3399ff',
				accentText: '#ffffff',
				fontFamily: '"Segoe UI", "Tahoma", sans-serif',
				fontSize: '12px',
				radius: '2px',
				btnBg: 'linear-gradient(180deg, #f2f2f2 0%, #ebebeb 50%, #dddddd 51%, #cfcfcf 100%)',
				btnBorder: '1px solid #707070',
				primaryBg: 'linear-gradient(180deg, #f2f2f2 0%, #ebebeb 50%, #dddddd 51%, #cfcfcf 100%)',
				primaryText: '#000000',
				primaryBorder: '1px solid #3c7fb1',
			};
		case 'win95':
		case 'win98':
		case 'winme':
		case 'winnt4':
		case 'win2k':
			return {
				bg: '#d4d0c8',
				surface: '#ffffff',
				text: '#000000',
				border: '#808080',
				accent: '#0a246a',
				accentText: '#ffffff',
				fontFamily: '"MS Sans Serif", "Tahoma", sans-serif',
				fontSize: '11px',
				radius: '0px',
				btnBg: '#d4d0c8',
				btnBorder: '2px outset #ffffff',
				primaryBg: '#d4d0c8',
				primaryText: '#000000',
				primaryBorder: '2px outset #000000',
			};
		case 'winxp':
		default:
			return {
				bg: '#ece9d8',
				surface: '#ffffff',
				text: '#000000',
				border: '#7f9db9',
				accent: '#316ac5',
				accentText: '#ffffff',
				fontFamily: '"Tahoma", "Noto Sans", sans-serif',
				fontSize: '11px',
				radius: '3px',
				btnBg: 'linear-gradient(180deg, #ffffff 0%, #ece9d8 85%, #dcd6c2 100%)',
				btnBorder: '1px solid #7f9db9',
				primaryBg: 'linear-gradient(180deg, #ffffff 0%, #ece9d8 85%, #dcd6c2 100%)',
				primaryText: '#000000',
				primaryBorder: '1px solid #003c74',
			};
	}
}

function makeWin32DialogButton(
	text: string,
	palette: Win32DialogPalette,
	primary = false,
): HTMLButtonElement {
	const btn = document.createElement('button');
	btn.type = 'button';
	btn.textContent = text;
	btn.style.minWidth = '76px';
	btn.style.height = '24px';
	btn.style.padding = '0 12px';
	btn.style.fontFamily = palette.fontFamily;
	btn.style.fontSize = palette.fontSize;
	btn.style.color = primary ? palette.primaryText : palette.text;
	btn.style.background = primary ? palette.primaryBg : palette.btnBg;
	btn.style.border = primary ? palette.primaryBorder : palette.btnBorder;
	btn.style.borderRadius = palette.radius;
	btn.style.cursor = 'pointer';
	btn.style.boxSizing = 'border-box';
	return btn;
}

function colorRefToHex(colorRef: number): string {
	const r = colorRef & 0xff;
	const g = (colorRef >> 8) & 0xff;
	const b = (colorRef >> 16) & 0xff;
	return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function hexToColorRef(hex: string): number {
	const clean = hex.replace(/^#/, '').trim();
	if (!/^[0-9a-fA-F]{6}$/.test(clean)) return 0;
	const r = parseInt(clean.slice(0, 2), 16);
	const g = parseInt(clean.slice(2, 4), 16);
	const b = parseInt(clean.slice(4, 6), 16);
	return ((b << 16) | (g << 8) | r) >>> 0;
}

function buildFontPreviewStack(faceName: string): string {
	const safe = (faceName || 'MS Sans Serif').replace(/["';\\\r\n]/g, '').trim() || 'MS Sans Serif';
	const lower = safe.toLowerCase();
	if (
		lower.includes('mono') ||
		lower.includes('courier') ||
		lower.includes('consolas') ||
		lower.includes('fixedsys') ||
		lower.includes('terminal') ||
		lower.includes('lucida console')
	) {
		return `"${safe}", "Liberation Mono", "DejaVu Sans Mono", monospace`;
	}
	if (
		!lower.includes('sans') &&
		(lower.includes('serif') ||
			lower.includes('times') ||
			lower.includes('georgia') ||
			lower.includes('cambria') ||
			lower.includes('palatino'))
	) {
		return `"${safe}", "Liberation Serif", "DejaVu Serif", serif`;
	}
	if (lower.includes('comic')) {
		return `"${safe}", "Comic Neue", cursive`;
	}
	return `"${safe}", "Liberation Sans", "DejaVu Sans", sans-serif`;
}

const DEFAULT_WIN32_FONT_FAMILIES: readonly string[] = [
	'Arial',
	'Arial Black',
	'Calibri',
	'Cambria',
	'Comic Sans MS',
	'Consolas',
	'Courier New',
	'DejaVu Sans',
	'DejaVu Sans Mono',
	'DejaVu Serif',
	'Fixedsys',
	'Franklin Gothic Medium',
	'Georgia',
	'Impact',
	'Liberation Mono',
	'Liberation Sans',
	'Liberation Serif',
	'Lucida Console',
	'Lucida Sans Unicode',
	'Marlett',
	'Microsoft Sans Serif',
	'MS Sans Serif',
	'MS Serif',
	'Noto Sans',
	'Noto Serif',
	'Palatino Linotype',
	'Segoe UI',
	'Segoe UI Emoji',
	'Segoe UI Symbol',
	'Symbol',
	'System',
	'Tahoma',
	'Terminal',
	'Times New Roman',
	'Trebuchet MS',
	'Verdana',
	'Webdings',
	'Wingdings',
	'Wingdings 2',
	'Wingdings 3',
];

const WIN32_FONT_STYLES: ReadonlyArray<{ label: string; weight: number; italic: boolean }> = [
	{ label: 'Regular', weight: 400, italic: false },
	{ label: 'Italic', weight: 400, italic: true },
	{ label: 'Bold', weight: 700, italic: false },
	{ label: 'Bold Italic', weight: 700, italic: true },
];

const WIN32_FONT_SIZES: readonly number[] = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

const WIN32_CLASSIC_48_COLORS: readonly string[] = [
	'#ff8080', '#ffff80', '#80ff80', '#00ff80', '#80ffff', '#0080ff', '#ff80c0', '#ff80ff',
	'#ff0000', '#ffff00', '#80ff00', '#00ff40', '#00ffff', '#0080c0', '#8080c0', '#ff00ff',
	'#804040', '#ff8040', '#00ff00', '#008080', '#004080', '#8080ff', '#800040', '#ff0080',
	'#800000', '#ff8000', '#008000', '#008040', '#0000ff', '#0000a0', '#800080', '#8000ff',
	'#400000', '#804000', '#004000', '#004040', '#000080', '#000040', '#400040', '#400080',
	'#000000', '#808000', '#808040', '#808080', '#408080', '#c0c0c0', '#400040', '#ffffff',
];

function openWin32FontDialog(
	api: DesktopAPI,
	req: Win32FontDialogRequest,
	parentWin?: DesktopWindow,
	osProfile?: Win32CompatProfile,
): Promise<Win32FontDialogResult | null> {
	return new Promise<Win32FontDialogResult | null>((resolve) => {
		let settled = false;
		const finish = (value: Win32FontDialogResult | null): void => {
			if (settled) return;
			settled = true;
			resolve(value);
		};

		const palette = getWin32DialogPalette(osProfile);
		const fontSet = new Map<string, string>();
		for (const name of req.availableFonts && req.availableFonts.length > 0 ? req.availableFonts : DEFAULT_WIN32_FONT_FAMILIES) {
			const clean = name.trim();
			if (clean) fontSet.set(clean.toLowerCase(), clean);
		}
		if (typeof document !== 'undefined' && document.fonts) {
			try {
				for (const face of document.fonts) {
					const raw = (face.family || '').replace(/^['"]|['"]$/g, '').trim();
					if (raw && raw.length <= 31 && !fontSet.has(raw.toLowerCase())) {
						fontSet.set(raw.toLowerCase(), raw);
					}
				}
			} catch {
				// Ignore restricted document.fonts access.
			}
		}
		const initialFace = (req.faceName || 'Lucida Console').trim() || 'Lucida Console';
		if (!fontSet.has(initialFace.toLowerCase())) {
			fontSet.set(initialFace.toLowerCase(), initialFace);
		}
		const fontList = [...fontSet.values()].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));

		let selectedFace = fontSet.get(initialFace.toLowerCase()) ?? initialFace;
		let selectedWeight = req.weight >= 600 ? 700 : 400;
		let selectedItalic = Boolean(req.italic);
		let selectedSize = Math.max(6, Math.min(144, Math.round(req.pointSize || 10)));
		let selectedUnderline = Boolean(req.underline);
		let selectedStrikeOut = Boolean(req.strikeOut);
		let selectedColorHex = colorRefToHex(req.rgbColors ?? 0);
		const showColorPicker = (req.flags & 0x0100 /* CF_EFFECTS */) !== 0;

		const dlgWin = resolveWin32HostApi(api).openWindow({
			title: 'Font',
			appId: 'win32-font-dialog',
			width: 444,
			height: 368,
			minWidth: 420,
			minHeight: 350,
			position: 'center',
			resizable: false,
			render: (win: DesktopWindow) => {
				const root = document.createElement('div');
				root.className = 'vo-app-root vo-win32-font-dialog';
				root.style.width = '100%';
				root.style.height = '100%';
				root.style.display = 'flex';
				root.style.flexDirection = 'column';
				root.style.background = palette.bg;
				root.style.color = palette.text;
				root.style.fontFamily = palette.fontFamily;
				root.style.fontSize = palette.fontSize;
				root.style.boxSizing = 'border-box';
				root.style.padding = '10px 12px';
				root.style.gap = '10px';
				root.style.userSelect = 'none';

				const topGrid = document.createElement('div');
				topGrid.style.display = 'grid';
				topGrid.style.gridTemplateColumns = '1.6fr 1.05fr 0.65fr';
				topGrid.style.gap = '10px';
				topGrid.style.flex = '0 0 auto';

				const makeColumn = (labelText: string): {
					col: HTMLDivElement;
					input: HTMLInputElement;
					list: HTMLDivElement;
				} => {
					const col = document.createElement('div');
					col.style.display = 'flex';
					col.style.flexDirection = 'column';
					col.style.gap = '3px';
					col.style.minWidth = '0';

					const lbl = document.createElement('div');
					lbl.textContent = labelText;
					lbl.style.fontWeight = '400';

					const input = document.createElement('input');
					input.type = 'text';
					input.style.width = '100%';
					input.style.height = '21px';
					input.style.padding = '0 4px';
					input.style.border = `1px solid ${palette.border}`;
					input.style.borderRadius = palette.radius;
					input.style.background = palette.surface;
					input.style.color = palette.text;
					input.style.fontFamily = palette.fontFamily;
					input.style.fontSize = palette.fontSize;
					input.style.boxSizing = 'border-box';

					const list = document.createElement('div');
					list.setAttribute('role', 'listbox');
					list.style.height = '112px';
					list.style.overflowY = 'auto';
					list.style.border = `1px solid ${palette.border}`;
					list.style.borderRadius = palette.radius;
					list.style.background = palette.surface;
					list.style.boxSizing = 'border-box';

					col.append(lbl, input, list);
					return { col, input, list };
				};

				const faceCol = makeColumn('Font:');
				const styleCol = makeColumn('Font style:');
				const sizeCol = makeColumn('Size:');
				topGrid.append(faceCol.col, styleCol.col, sizeCol.col);

				const makeListItem = (label: string, onSelect: () => void, fontPreview?: string): HTMLDivElement => {
					const row = document.createElement('div');
					row.setAttribute('role', 'option');
					row.textContent = label;
					row.style.padding = '2px 5px';
					row.style.cursor = 'pointer';
					row.style.whiteSpace = 'nowrap';
					row.style.overflow = 'hidden';
					row.style.textOverflow = 'ellipsis';
					if (fontPreview) {
						row.style.fontFamily = fontPreview;
					}
					row.addEventListener('click', onSelect);
					return row;
				};

				const faceRows = new Map<string, HTMLDivElement>();
				const styleRows: Array<{ label: string; weight: number; italic: boolean; el: HTMLDivElement }> = [];
				const sizeRows = new Map<number, HTMLDivElement>();

				const midRow = document.createElement('div');
				midRow.style.display = 'grid';
				midRow.style.gridTemplateColumns = '1fr 1.45fr';
				midRow.style.gap = '10px';
				midRow.style.flex = '1 1 auto';
				midRow.style.minHeight = '96px';

				const effectsBox = document.createElement('fieldset');
				effectsBox.style.margin = '0';
				effectsBox.style.padding = '6px 8px';
				effectsBox.style.border = `1px solid ${palette.border}`;
				effectsBox.style.borderRadius = palette.radius;
				effectsBox.style.display = 'flex';
				effectsBox.style.flexDirection = 'column';
				effectsBox.style.gap = '6px';
				const effectsLegend = document.createElement('legend');
				effectsLegend.textContent = 'Effects';
				effectsLegend.style.padding = '0 4px';
				effectsBox.appendChild(effectsLegend);

				const makeCheckbox = (label: string, checked: boolean, onChange: (v: boolean) => void): HTMLLabelElement => {
					const wrap = document.createElement('label');
					wrap.style.display = 'flex';
					wrap.style.alignItems = 'center';
					wrap.style.gap = '6px';
					wrap.style.cursor = 'pointer';
					const cb = document.createElement('input');
					cb.type = 'checkbox';
					cb.checked = checked;
					cb.addEventListener('change', () => onChange(cb.checked));
					const txt = document.createElement('span');
					txt.textContent = label;
					wrap.append(cb, txt);
					return wrap;
				};

				const strikeCheck = makeCheckbox('Strikeout', selectedStrikeOut, (v) => {
					selectedStrikeOut = v;
					updatePreview();
				});
				const underlineCheck = makeCheckbox('Underline', selectedUnderline, (v) => {
					selectedUnderline = v;
					updatePreview();
				});
				effectsBox.append(strikeCheck, underlineCheck);

				if (showColorPicker) {
					const colorRow = document.createElement('label');
					colorRow.style.display = 'flex';
					colorRow.style.alignItems = 'center';
					colorRow.style.gap = '6px';
					colorRow.style.marginTop = '2px';
					const colorLbl = document.createElement('span');
					colorLbl.textContent = 'Color:';
					const colorInput = document.createElement('input');
					colorInput.type = 'color';
					colorInput.value = selectedColorHex;
					colorInput.style.width = '44px';
					colorInput.style.height = '20px';
					colorInput.style.padding = '0';
					colorInput.style.border = `1px solid ${palette.border}`;
					colorInput.addEventListener('input', () => {
						selectedColorHex = colorInput.value;
						updatePreview();
					});
					colorRow.append(colorLbl, colorInput);
					effectsBox.appendChild(colorRow);
				}

				const sampleBox = document.createElement('fieldset');
				sampleBox.style.margin = '0';
				sampleBox.style.padding = '6px 8px';
				sampleBox.style.border = `1px solid ${palette.border}`;
				sampleBox.style.borderRadius = palette.radius;
				sampleBox.style.display = 'flex';
				sampleBox.style.flexDirection = 'column';
				const sampleLegend = document.createElement('legend');
				sampleLegend.textContent = 'Sample';
				sampleLegend.style.padding = '0 4px';
				const sampleCanvas = document.createElement('div');
				sampleCanvas.textContent = 'AaBbYyZz';
				sampleCanvas.style.flex = '1';
				sampleCanvas.style.display = 'flex';
				sampleCanvas.style.alignItems = 'center';
				sampleCanvas.style.justifyContent = 'center';
				sampleCanvas.style.background = palette.surface;
				sampleCanvas.style.border = `1px solid ${palette.border}`;
				sampleCanvas.style.overflow = 'hidden';
				sampleCanvas.style.whiteSpace = 'nowrap';
				sampleCanvas.style.minHeight = '64px';
				sampleBox.append(sampleLegend, sampleCanvas);

				midRow.append(effectsBox, sampleBox);

				const applyRowSelection = (el: HTMLDivElement, selected: boolean): void => {
					el.setAttribute('aria-selected', selected ? 'true' : 'false');
					el.style.background = selected ? palette.accent : '';
					el.style.color = selected ? palette.accentText : palette.text;
				};

				const getStyleLabel = (): string => {
					if (selectedWeight >= 600 && selectedItalic) return 'Bold Italic';
					if (selectedWeight >= 600) return 'Bold';
					if (selectedItalic) return 'Italic';
					return 'Regular';
				};

				const updatePreview = (): void => {
					faceCol.input.value = selectedFace;
					styleCol.input.value = getStyleLabel();
					sizeCol.input.value = String(selectedSize);

					for (const [key, row] of faceRows) {
						applyRowSelection(row, key === selectedFace.toLowerCase());
					}
					for (const st of styleRows) {
						applyRowSelection(st.el, st.weight === selectedWeight && st.italic === selectedItalic);
					}
					for (const [sz, row] of sizeRows) {
						applyRowSelection(row, sz === selectedSize);
					}

					const previewPx = Math.max(9, Math.min(48, Math.round((selectedSize * 96) / 72)));
					sampleCanvas.style.fontFamily = buildFontPreviewStack(selectedFace);
					sampleCanvas.style.fontSize = `${previewPx}px`;
					sampleCanvas.style.fontWeight = selectedWeight >= 600 ? '700' : '400';
					sampleCanvas.style.fontStyle = selectedItalic ? 'italic' : 'normal';
					const decos: string[] = [];
					if (selectedUnderline) decos.push('underline');
					if (selectedStrikeOut) decos.push('line-through');
					sampleCanvas.style.textDecoration = decos.length > 0 ? decos.join(' ') : 'none';
					sampleCanvas.style.color = showColorPicker ? selectedColorHex : '#000000';
				};

				for (const name of fontList) {
					const row = makeListItem(name, () => {
						selectedFace = name;
						updatePreview();
					});
					faceRows.set(name.toLowerCase(), row);
					faceCol.list.appendChild(row);
				}

				for (const st of WIN32_FONT_STYLES) {
					const row = makeListItem(st.label, () => {
						selectedWeight = st.weight;
						selectedItalic = st.italic;
						updatePreview();
					});
					row.style.fontWeight = st.weight >= 600 ? '700' : '400';
					row.style.fontStyle = st.italic ? 'italic' : 'normal';
					styleRows.push({ ...st, el: row });
					styleCol.list.appendChild(row);
				}

				for (const sz of WIN32_FONT_SIZES) {
					const row = makeListItem(String(sz), () => {
						selectedSize = sz;
						updatePreview();
					});
					sizeRows.set(sz, row);
					sizeCol.list.appendChild(row);
				}

				faceCol.input.addEventListener('input', () => {
					const q = faceCol.input.value.trim().toLowerCase();
					if (!q) return;
					const match = fontList.find((f) => f.toLowerCase().startsWith(q));
					if (match) {
						selectedFace = match;
						const row = faceRows.get(match.toLowerCase());
						row?.scrollIntoView({ block: 'nearest' });
						for (const [key, r] of faceRows) {
							applyRowSelection(r, key === match.toLowerCase());
						}
						sampleCanvas.style.fontFamily = buildFontPreviewStack(selectedFace);
					}
				});

				sizeCol.input.addEventListener('change', () => {
					const parsed = parseInt(sizeCol.input.value, 10);
					if (Number.isFinite(parsed) && parsed >= 6 && parsed <= 144) {
						selectedSize = parsed;
						updatePreview();
					} else {
						sizeCol.input.value = String(selectedSize);
					}
				});

				const footer = document.createElement('div');
				footer.style.display = 'flex';
				footer.style.justifyContent = 'flex-end';
				footer.style.gap = '8px';
				footer.style.marginTop = 'auto';

				const submit = (): void => {
					const typedSize = parseInt(sizeCol.input.value, 10);
					const finalSize = Number.isFinite(typedSize) && typedSize >= 6 && typedSize <= 144 ? typedSize : selectedSize;
					finish({
						faceName: selectedFace,
						pointSize: finalSize,
						weight: selectedWeight,
						italic: selectedItalic,
						underline: selectedUnderline,
						strikeOut: selectedStrikeOut,
						rgbColors: showColorPicker ? hexToColorRef(selectedColorHex) : req.rgbColors,
					});
					win.close();
				};

				const okBtn = makeWin32DialogButton('OK', palette, true);
				okBtn.addEventListener('click', submit);
				const cancelBtn = makeWin32DialogButton('Cancel', palette, false);
				cancelBtn.addEventListener('click', () => {
					finish(null);
					win.close();
				});
				footer.append(okBtn, cancelBtn);

				const onKeyDown = (ev: KeyboardEvent): void => {
					if (ev.key === 'Enter') {
						ev.preventDefault();
						ev.stopPropagation();
						submit();
					} else if (ev.key === 'Escape') {
						ev.preventDefault();
						ev.stopPropagation();
						finish(null);
						win.close();
					}
				};
				root.addEventListener('keydown', onKeyDown);

				root.append(topGrid, midRow, footer);
				win.content.replaceChildren(root);
				updatePreview();

				queueMicrotask(() => {
					faceRows.get(selectedFace.toLowerCase())?.scrollIntoView({ block: 'center' });
					sizeRows.get(selectedSize)?.scrollIntoView({ block: 'center' });
					okBtn.focus();
				});

				return () => {
					root.removeEventListener('keydown', onKeyDown);
					finish(null);
				};
			},
		});
		if (parentWin) {
			dlgWin.setTransientFor(parentWin);
		}
	});
}

function openWin32ColorDialog(
	api: DesktopAPI,
	req: Win32ColorDialogRequest,
	parentWin?: DesktopWindow,
	osProfile?: Win32CompatProfile,
): Promise<number | null> {
	return new Promise<number | null>((resolve) => {
		let settled = false;
		const finish = (value: number | null): void => {
			if (settled) return;
			settled = true;
			resolve(value);
		};

		const palette = getWin32DialogPalette(osProfile);
		let selectedHex = colorRefToHex(req.rgbColor ?? 0);

		const dlgWin = resolveWin32HostApi(api).openWindow({
			title: 'Color',
			appId: 'win32-color-dialog',
			width: 340,
			height: 300,
			minWidth: 320,
			minHeight: 280,
			position: 'center',
			resizable: false,
			render: (win: DesktopWindow) => {
				const root = document.createElement('div');
				root.className = 'vo-app-root vo-win32-color-dialog';
				root.style.width = '100%';
				root.style.height = '100%';
				root.style.display = 'flex';
				root.style.flexDirection = 'column';
				root.style.background = palette.bg;
				root.style.color = palette.text;
				root.style.fontFamily = palette.fontFamily;
				root.style.fontSize = palette.fontSize;
				root.style.boxSizing = 'border-box';
				root.style.padding = '10px 12px';
				root.style.gap = '10px';
				root.style.userSelect = 'none';

				const basicLbl = document.createElement('div');
				basicLbl.textContent = 'Basic colors:';

				const grid = document.createElement('div');
				grid.style.display = 'grid';
				grid.style.gridTemplateColumns = 'repeat(8, 1fr)';
				grid.style.gap = '5px';

				const swatches: Array<{ hex: string; btn: HTMLButtonElement }> = [];
				const colorInput = document.createElement('input');
				const hexInput = document.createElement('input');
				const previewSwatch = document.createElement('div');
				const rgbLabel = document.createElement('div');

				const syncUi = (hex: string): void => {
					selectedHex = hex.toLowerCase();
					colorInput.value = selectedHex;
					hexInput.value = selectedHex.toUpperCase();
					previewSwatch.style.background = selectedHex;
					const cr = hexToColorRef(selectedHex);
					rgbLabel.textContent = `R: ${cr & 0xff}  G: ${(cr >> 8) & 0xff}  B: ${(cr >> 16) & 0xff}`;
					for (const sw of swatches) {
						sw.btn.style.outline = sw.hex === selectedHex ? `2px solid ${palette.accent}` : 'none';
						sw.btn.style.outlineOffset = '1px';
					}
				};

				for (const hex of WIN32_CLASSIC_48_COLORS) {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.title = hex.toUpperCase();
					btn.style.height = '20px';
					btn.style.background = hex;
					btn.style.border = `1px solid ${palette.border}`;
					btn.style.cursor = 'pointer';
					btn.style.padding = '0';
					btn.addEventListener('click', () => syncUi(hex));
					swatches.push({ hex: hex.toLowerCase(), btn });
					grid.appendChild(btn);
				}

				const customRow = document.createElement('div');
				customRow.style.display = 'flex';
				customRow.style.alignItems = 'center';
				customRow.style.gap = '8px';
				customRow.style.marginTop = '2px';

				previewSwatch.style.width = '36px';
				previewSwatch.style.height = '24px';
				previewSwatch.style.border = `1px solid ${palette.border}`;
				previewSwatch.style.borderRadius = palette.radius;

				colorInput.type = 'color';
				colorInput.style.width = '36px';
				colorInput.style.height = '24px';
				colorInput.style.padding = '0';
				colorInput.style.border = `1px solid ${palette.border}`;
				colorInput.style.cursor = 'pointer';
				colorInput.addEventListener('input', () => syncUi(colorInput.value));

				hexInput.type = 'text';
				hexInput.maxLength = 7;
				hexInput.style.width = '76px';
				hexInput.style.height = '22px';
				hexInput.style.padding = '0 5px';
				hexInput.style.border = `1px solid ${palette.border}`;
				hexInput.style.borderRadius = palette.radius;
				hexInput.style.background = palette.surface;
				hexInput.style.color = palette.text;
				hexInput.style.fontFamily = '"Consolas", "Liberation Mono", monospace';
				hexInput.style.fontSize = '11px';
				hexInput.addEventListener('change', () => {
					const val = hexInput.value.trim();
					if (/^#?[0-9a-fA-F]{6}$/.test(val)) {
						syncUi(val.startsWith('#') ? val : `#${val}`);
					} else {
						hexInput.value = selectedHex.toUpperCase();
					}
				});

				rgbLabel.style.fontSize = '11px';
				rgbLabel.style.opacity = '0.85';
				customRow.append(previewSwatch, colorInput, hexInput, rgbLabel);

				const footer = document.createElement('div');
				footer.style.display = 'flex';
				footer.style.justifyContent = 'flex-end';
				footer.style.gap = '8px';
				footer.style.marginTop = 'auto';

				const submit = (): void => {
					finish(hexToColorRef(selectedHex));
					win.close();
				};

				const okBtn = makeWin32DialogButton('OK', palette, true);
				okBtn.addEventListener('click', submit);
				const cancelBtn = makeWin32DialogButton('Cancel', palette, false);
				cancelBtn.addEventListener('click', () => {
					finish(null);
					win.close();
				});
				footer.append(okBtn, cancelBtn);

				const onKeyDown = (ev: KeyboardEvent): void => {
					if (ev.key === 'Enter') {
						ev.preventDefault();
						ev.stopPropagation();
						submit();
					} else if (ev.key === 'Escape') {
						ev.preventDefault();
						ev.stopPropagation();
						finish(null);
						win.close();
					}
				};
				root.addEventListener('keydown', onKeyDown);

				root.append(basicLbl, grid, customRow, footer);
				win.content.replaceChildren(root);
				syncUi(selectedHex);

				queueMicrotask(() => {
					okBtn.focus();
				});

				return () => {
					root.removeEventListener('keydown', onKeyDown);
					finish(null);
				};
			},
		});
		if (parentWin) {
			dlgWin.setTransientFor(parentWin);
		}
	});
}

function quoteWinArg(arg: string): string {
	if (!/[\s"]/.test(arg)) return arg;
	return `"${arg.replace(/"/g, '\\"')}"`;
}

function formatError(err: unknown): { summary: string; detail: string } {
	if (err instanceof Error) {
		return {
			summary: err.message || err.name || 'Unknown error',
			detail: err.stack && err.stack !== err.message ? err.stack : '',
		};
	}
	return { summary: String(err), detail: '' };
}

function getMessageBoxButtons(type: number): string[] {
	switch (type & 0x000f) {
		case 0x0001:
			return ['OK', 'Cancel'];
		case 0x0002:
			return ['Abort', 'Retry', 'Ignore'];
		case 0x0003:
			return ['Yes', 'No', 'Cancel'];
		case 0x0004:
			return ['Yes', 'No'];
		case 0x0005:
			return ['Retry', 'Cancel'];
		default:
			return ['OK'];
	}
}

function getMessageBoxIcon(type: number): string {
	switch (type & 0x00f0) {
		case 0x0010:
			return 'status/16/dialog-error.png';
		case 0x0020:
			return 'status/16/dialog-question.png';
		case 0x0030:
			return 'status/16/dialog-warning.png';
		case 0x0040:
			return 'status/16/dialog-information.png';
		default:
			return 'categories/16/applications-system.png';
	}
}

function detectMessageBoxProfile(
	parentWin?: DesktopWindow,
	explicitProfile?: Win32CompatProfile,
): Win32CompatProfile | undefined {
	if (explicitProfile) return explicitProfile;
	const hostEl = parentWin?.content ?? (typeof document !== 'undefined' ? document.body : null);
	if (hostEl) {
		const profiles: Win32CompatProfile[] = [
			'win11',
			'win10',
			'win81',
			'win7',
			'winxp',
			'win2k',
			'winnt4',
			'winme',
			'win98',
			'win95',
		];
		for (const p of profiles) {
			if (hostEl.closest?.(`.kd-profile-${p}`) || document.querySelector?.(`.kd-profile-${p}`)) {
				return p;
			}
		}
	}
	return getActiveWin32CompatOverride();
}

function openWin32MessageBox(
	api: DesktopAPI,
	event: Win32MessageBoxEvent,
	parentWin?: DesktopWindow,
	osProfile?: Win32CompatProfile,
): DesktopWindow {
	const text = event.text || '';
	const resolvedProfile = detectMessageBoxProfile(parentWin, osProfile);
	const palette = getWin32DialogPalette(resolvedProfile);
	const isModernSurface =
		resolvedProfile === 'win7' ||
		resolvedProfile === 'win81' ||
		resolvedProfile === 'win10' ||
		resolvedProfile === 'win11';
	const surfaceBg = isModernSurface ? '#f0f0f0' : palette.bg;
	const bodyIconUrl = getWinXpMessageBoxIconUrl(event.type);
	const lines = text.split(/\r?\n/);
	const longestLine = lines.reduce((max, line) => Math.max(max, line.length), 0);
	const estimatedRows = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 48)), 0);
	const iconPad = bodyIconUrl ? 48 : 0;
	const width = Math.max(320, Math.min(500, Math.round(longestLine * 7.2 + 76 + iconPad)));
	const height = Math.max(156, Math.min(400, estimatedRows * 20 + 124));
	const buttons = getMessageBoxButtons(event.type);

	const dlgWin = resolveWin32HostApi(api).openWindow({
		title: event.caption || 'Message',
		appId: 'win32-messagebox',
		icon: iconUrl(getMessageBoxIcon(event.type)),
		width,
		height,
		minWidth: 280,
		minHeight: 144,
		position: 'center',
		resizable: false,
		render: (win: DesktopWindow) => {
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-msgbox';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.background = surfaceBg;
			root.style.color = palette.text;
			root.style.fontFamily = palette.fontFamily;
			root.style.fontSize = palette.fontSize;
			root.style.boxSizing = 'border-box';
			root.style.overflow = 'hidden';

			const body = document.createElement('div');
			body.style.flex = '1';
			body.style.display = 'flex';
			body.style.alignItems = 'center';
			body.style.gap = '12px';
			body.style.padding = '16px 20px 12px 20px';
			body.style.overflowX = 'hidden';
			body.style.overflowY = estimatedRows > 10 ? 'auto' : 'hidden';

			if (bodyIconUrl) {
				const iconImg = document.createElement('img');
				iconImg.src = bodyIconUrl;
				iconImg.alt = '';
				iconImg.width = 32;
				iconImg.height = 32;
				iconImg.draggable = false;
				iconImg.style.width = '32px';
				iconImg.style.height = '32px';
				iconImg.style.flexShrink = '0';
				iconImg.style.imageRendering = 'pixelated';
				iconImg.style.display = 'block';
				body.appendChild(iconImg);
			}

			const textEl = document.createElement('div');
			textEl.style.flex = '1';
			textEl.style.whiteSpace = 'pre-wrap';
			textEl.style.wordBreak = 'break-word';
			textEl.style.lineHeight = '1.45';
			textEl.style.userSelect = 'text';
			renderWin32TextWithLinks(document, textEl, text, false);
			body.appendChild(textEl);

			const footer = document.createElement('div');
			footer.style.display = 'flex';
			footer.style.justifyContent = isModernSurface ? 'flex-end' : 'center';
			footer.style.alignItems = 'center';
			footer.style.gap = '8px';
			footer.style.padding = '10px 16px 12px 16px';
			footer.style.background = surfaceBg;
			footer.style.flexShrink = '0';

			let firstBtn: HTMLButtonElement | null = null;
			for (let i = 0; i < buttons.length; i++) {
				const btn = makeWin32DialogButton(buttons[i], palette, i === 0);
				btn.addEventListener('click', () => win.close());
				if (i === 0) firstBtn = btn;
				footer.appendChild(btn);
			}

			const onKeyDown = (ev: KeyboardEvent): void => {
				if (ev.key === 'Escape' || ev.key === 'Enter') {
					ev.preventDefault();
					ev.stopPropagation();
					win.close();
				}
			};
			root.tabIndex = -1;
			root.addEventListener('keydown', onKeyDown);

			root.append(body, footer);
			win.content.replaceChildren(root);

			queueMicrotask(() => {
				firstBtn?.focus();
			});

			return () => {
				root.removeEventListener('keydown', onKeyDown);
			};
		},
	});
	if (parentWin) {
		dlgWin.setTransientFor(parentWin);
	}
	return dlgWin;
}

const WS_EX_TOOLWINDOW = 0x0000_0080;
const WS_MINMAXBOX = 0x0003_0000;
const WIN32_RUNNER_CONTROLS_STYLE_ID = 'vibeos-win32-runner-controls-style';

const CLASSIC_COMBO_ARROW_SVG =
	"url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='18' viewBox='0 0 16 18'%3E%3Crect x='0' y='0' width='16' height='18' fill='%23d4d0c8'/%3E%3Cpath d='M0 0h15v1H1v16H0z' fill='%23ffffff'/%3E%3Cpath d='M1 1h13v1H2v14H1z' fill='%23ece9d8'/%3E%3Cpath d='M15 0h1v18H0v-1h15z' fill='%23404040'/%3E%3Cpath d='M14 1h1v16H1v-1h13z' fill='%23808080'/%3E%3Cpath d='M5 7h7L8.5 11z' fill='%23000000'/%3E%3C/svg%3E\")";

function ensureWin32RunnerControlStyles(): void {
	if (typeof document === 'undefined') return;
	if (document.getElementById(WIN32_RUNNER_CONTROLS_STYLE_ID)) return;
	const style = document.createElement('style');
	style.id = WIN32_RUNNER_CONTROLS_STYLE_ID;
	style.textContent = [
		'.w32-desktop select,',
		'.w32-desktop select.w32-combobox {',
		'  appearance: none !important;',
		'  -webkit-appearance: none !important;',
		'  -moz-appearance: none !important;',
		'  box-sizing: border-box !important;',
		'  background-color: #ffffff !important;',
		`  background-image: ${CLASSIC_COMBO_ARROW_SVG} !important;`,
		'  background-repeat: no-repeat !important;',
		'  background-position: right 1px center !important;',
		'  background-size: 16px calc(100% - 2px) !important;',
		'  border: 1px solid #808080 !important;',
		'  border-right-color: #ffffff !important;',
		'  border-bottom-color: #ffffff !important;',
		'  box-shadow: inset 1px 1px 0 #404040, inset -1px -1px 0 #d4d0c8 !important;',
		'  border-radius: 0 !important;',
		'  padding: 1px 19px 1px 4px !important;',
		'  margin: 0 !important;',
		'  color: #000000 !important;',
		'  font-family: Tahoma, "MS Sans Serif", Arial, sans-serif !important;',
		'  font-size: 11px !important;',
		'  line-height: 1.2 !important;',
		'  min-width: 0 !important;',
		'  max-width: none !important;',
		'  overflow: hidden !important;',
		'  text-overflow: ellipsis !important;',
		'}',
		'.w32-desktop .w32-toolbar,',
		'.w32-desktop [data-w32-class="ToolbarWindow32"] {',
		'  box-sizing: border-box !important;',
		'  overflow: visible !important;',
		'}',
		'.w32-desktop .w32-statusbar {',
		'  position: relative !important;',
		'  display: flex !important;',
		'  align-items: center !important;',
		'  box-sizing: border-box !important;',
		'  padding: 1px 2px !important;',
		'  gap: 2px !important;',
		'  overflow: hidden !important;',
		'  font-family: Tahoma, "MS Sans Serif", Arial, sans-serif !important;',
		'  font-size: 11px !important;',
		'}',
		'.w32-desktop .w32-statusbar:has(.w32-statusbar-grip) {',
		'  padding-right: 18px !important;',
		'}',
		'.w32-desktop .w32-statusbar-pane {',
		'  display: flex !important;',
		'  align-items: center !important;',
		'  box-sizing: border-box !important;',
		'  padding: 0 4px !important;',
		'  min-width: 0 !important;',
		'  font-family: Tahoma, "MS Sans Serif", Arial, sans-serif !important;',
		'  font-size: 11px !important;',
		'  line-height: 1 !important;',
		'  overflow: hidden !important;',
		'  text-overflow: ellipsis !important;',
		'  white-space: nowrap !important;',
		'}',
		'.w32-desktop .w32-statusbar-grip {',
		'  position: absolute !important;',
		'  right: 2px !important;',
		'  bottom: 2px !important;',
		'  width: 14px !important;',
		'  height: 14px !important;',
		'  flex-shrink: 0 !important;',
		'  pointer-events: none !important;',
		'}',
		'.w32-desktop .w32-lv-header {',
		'  display: flex !important;',
		'  align-items: stretch !important;',
		'  box-sizing: border-box !important;',
		'  border-top: 1px solid var(--w32-light, #ffffff) !important;',
		'  border-bottom: 1px solid var(--w32-shadow, #808080) !important;',
		'  background: var(--w32-face, #ece9d8) !important;',
		'}',
		'.w32-desktop .w32-lv-col,',
		'.w32-desktop .w32-header-item {',
		'  display: flex !important;',
		'  align-items: center !important;',
		'  box-sizing: border-box !important;',
		'  padding: 0 4px !important;',
		'  height: 18px !important;',
		'  font-family: Tahoma, "MS Sans Serif", Arial, sans-serif !important;',
		'  font-size: 11px !important;',
		'  line-height: 1 !important;',
		'  border-top: 0 !important;',
		'  border-bottom: 0 !important;',
		'  border-left: 1px solid var(--w32-light, #ffffff) !important;',
		'  border-right: 1px solid var(--w32-shadow, #808080) !important;',
		'  overflow: hidden !important;',
		'  text-overflow: ellipsis !important;',
		'  white-space: nowrap !important;',
		'}',
		'.w32-desktop .w32-lv-cell {',
		'  display: flex !important;',
		'  align-items: center !important;',
		'  box-sizing: border-box !important;',
		'  padding: 0 4px !important;',
		'  font-family: Tahoma, "MS Sans Serif", Arial, sans-serif !important;',
		'  font-size: 11px !important;',
		'  line-height: 1 !important;',
		'  overflow: hidden !important;',
		'  text-overflow: ellipsis !important;',
		'  white-space: nowrap !important;',
		'}',
		'.w32-desktop .w32-tab-item {',
		'  display: inline-flex !important;',
		'  align-items: center !important;',
		'  box-sizing: border-box !important;',
		'  padding: 2px 6px !important;',
		'  font-family: Tahoma, "MS Sans Serif", Arial, sans-serif !important;',
		'  font-size: 11px !important;',
		'  line-height: 1.15 !important;',
		'}',
		'.w32-desktop .w32-btn,',
		'.w32-desktop .w32-static,',
		'.w32-desktop .w32-groupbox > legend {',
		'  font-family: Tahoma, "MS Sans Serif", Arial, sans-serif !important;',
		'  font-size: 11px !important;',
		'  box-sizing: border-box !important;',
		'}',
		'.vo-win32-toolwindow .vo-window-shade,',
		'.vo-win32-toolwindow .vo-window-min,',
		'.vo-win32-toolwindow .vo-window-max {',
		'  display: none !important;',
		'}',
	].join('\n');
	(document.head ?? document.documentElement)?.appendChild(style);
}

function computeSecondaryClientBounds(snap: Win32WindowSnapshot): { width: number; height: number } {
	const rawW = Math.max(120, Math.round(snap.clientRect.right - snap.clientRect.left));
	const rawH = Math.max(44, Math.round(snap.clientRect.bottom - snap.clientRect.top));
	let maxRight = rawW;
	let maxBottom = rawH;

	const walk = (children: Win32WindowSnapshot[], offsetX: number, offsetY: number): void => {
		for (const child of children) {
			if (!child.visible) continue;
			const childRight = Math.ceil(offsetX + child.rect.right);
			const childBottom = Math.ceil(offsetY + child.rect.bottom);
			if (childRight > maxRight && childRight <= rawW + 160) {
				maxRight = childRight;
			}
			if (childBottom > maxBottom && childBottom <= rawH + 120) {
				maxBottom = childBottom;
			}
			// Account for explicit toolbar button count when ToolbarWindow32 children pack tightly.
			if (child.toolbarButtons && child.toolbarButtons.length > 0) {
				const btnW = Math.max(20, child.toolbarButtonWidth ?? 23);
				let tbWidth = 4;
				for (const btn of child.toolbarButtons) {
					tbWidth += (btn.style & 0x01) !== 0 ? 8 : btnW;
				}
				const tbRight = Math.ceil(offsetX + child.rect.left + tbWidth + 4);
				if (tbRight > maxRight && tbRight <= rawW + 160) {
					maxRight = tbRight;
				}
			}
			if (child.children && child.children.length > 0) {
				walk(child.children, offsetX + child.rect.left, offsetY + child.rect.top);
			}
		}
	};

	if (snap.children && snap.children.length > 0) {
		walk(snap.children, 0, 0);
	}
	return {
		width: maxRight > rawW ? maxRight + 4 : rawW,
		height: maxBottom > rawH ? maxBottom + 4 : rawH,
	};
}

function measureRenderedOverflow(container: HTMLElement, baseW: number, baseH: number): { width: number; height: number } {
	let neededW = baseW;
	let neededH = baseH;
	if (container.scrollWidth > neededW && container.scrollWidth <= baseW + 180) {
		neededW = Math.ceil(container.scrollWidth);
	}
	if (container.scrollHeight > neededH && container.scrollHeight <= baseH + 120) {
		neededH = Math.ceil(container.scrollHeight);
	}
	const clientEl = container.querySelector('.w32-client') as HTMLElement | null;
	if (clientEl) {
		if (clientEl.scrollWidth > neededW && clientEl.scrollWidth <= baseW + 180) {
			neededW = Math.ceil(clientEl.scrollWidth);
		}
		if (clientEl.scrollHeight > neededH && clientEl.scrollHeight <= baseH + 120) {
			neededH = Math.ceil(clientEl.scrollHeight);
		}
		const children = clientEl.children;
		for (let i = 0; i < children.length; i++) {
			const el = children[i] as HTMLElement;
			const r = Math.ceil(el.offsetLeft + Math.max(el.offsetWidth, el.scrollWidth));
			const b = Math.ceil(el.offsetTop + Math.max(el.offsetHeight, el.scrollHeight));
			if (r > neededW && r <= baseW + 180) neededW = r + 4;
			if (b > neededH && b <= baseH + 120) neededH = b + 4;
		}
	}
	return { width: neededW, height: neededH };
}

function measureDesktopFrameChrome(targetWin: DesktopWindow): { frameW: number; frameH: number } {
	const outerRect = targetWin.element.getBoundingClientRect();
	const innerRect = targetWin.content.getBoundingClientRect();
	const outerW = outerRect.width > 0 ? outerRect.width : targetWin.element.offsetWidth;
	const outerH = outerRect.height > 0 ? outerRect.height : targetWin.element.offsetHeight;
	const innerW = innerRect.width > 0 ? innerRect.width : targetWin.content.clientWidth;
	const innerH = innerRect.height > 0 ? innerRect.height : targetWin.content.clientHeight;
	const frameW = outerW > innerW && innerW > 0 ? Math.round(outerW - innerW) : 2;
	const frameH = outerH > innerH && innerH > 0 ? Math.round(outerH - innerH) : 32;
	return { frameW, frameH };
}

const ownedSecondaryRecenterers = new WeakMap<DesktopWindow, Set<() => void>>();

function recenterOwnedSecondaryWindows(parentWin: DesktopWindow): void {
	const recenterers = ownedSecondaryRecenterers.get(parentWin);
	if (!recenterers) return;
	for (const fn of recenterers) {
		fn();
	}
}

function createSecondaryDesktopWindowHost(
	api: DesktopAPI,
	parentWin: DesktopWindow,
	spec: { id: string; icon?: string },
	theme: Win32HtmlTheme,
	snap: Win32WindowSnapshot,
	onUserClose: () => void,
	osProfile?: Win32CompatProfile,
): Win32SecondaryWindowHost {
	ensureWin32RunnerControlStyles();
	const initBounds = computeSecondaryClientBounds(snap);
	const initClientW = initBounds.width;
	const initClientH = initBounds.height;
	const initMenuBarH = snap.menu && snap.menu.items.length > 0 ? 19 : 0;
	const isPureCanvasPopup = !snap.children || snap.children.length === 0;
	const isResizable = (snap.style & WS_THICKFRAME) !== 0;
	const isToolWindow =
		((snap.exStyle ?? 0) & WS_EX_TOOLWINDOW) !== 0 ||
		(!isResizable && (snap.style & WS_MINMAXBOX) === 0 && initClientH <= 96);
	const initTitle = isCleanWin32Title(snap.text)
		? snap.text.trim()
		: (snap.text.trim() || 'Dialog');

	const hostContainer = document.createElement('div');
	hostContainer.className = `w32-desktop w32-theme-${theme} w32-embedded${isToolWindow ? ' w32-toolwindow' : ''}`;
	hostContainer.dataset.winTheme = winThemeForProfile(osProfile);
	if (osProfile) {
		hostContainer.dataset.w32Os = osProfile;
	}
	hostContainer.style.position = 'relative';
	hostContainer.style.width = '100%';
	hostContainer.style.height = '100%';
	hostContainer.style.overflow = 'hidden';

	let closingFromGuest = false;
	let closed = false;
	let lastTargetW = initClientW + 2;
	let lastTargetH = initClientH + initMenuBarH + 32;
	const isOwnedPopup =
		snap.parentHwnd !== 0 &&
		(snap.style & 0x4000_0000) === 0 && // !WS_CHILD
		(snap.style & 0x8000_0000) !== 0; // WS_POPUP
	const isBorderlessPopup =
		(snap.style & 0x8000_0000) !== 0 && // WS_POPUP
		(snap.style & 0x00c0_0000) === 0; // !WS_CAPTION

	if (isBorderlessPopup) {
		const workspaceEl = parentWin.element.parentElement ?? document.body;
		const overlay = document.createElement('div');
		overlay.className = 'vo-win32-popup-overlay';
		overlay.style.position = 'absolute';
		overlay.style.overflow = 'hidden';
		overlay.style.margin = '0';
		overlay.style.padding = '0';
		overlay.style.border = 'none';
		overlay.style.background = 'transparent';
		overlay.style.boxShadow = '0 4px 16px rgba(0,0,0,0.28)';
		overlay.style.width = `${Math.max(120, Math.round(initClientW))}px`;
		overlay.style.height = `${Math.max(44, Math.round(initClientH + initMenuBarH))}px`;
		overlay.appendChild(hostContainer);
		workspaceEl.appendChild(overlay);

		const syncZIndex = (): void => {
			const parentZ = Number.parseInt(getComputedStyle(parentWin.element).zIndex || '100', 10);
			overlay.style.zIndex = String((Number.isFinite(parentZ) ? parentZ : 100) + 2);
		};

		const positionOverlay = (): void => {
			if (closed) return;
			syncZIndex();
			const wsRect = workspaceEl.getBoundingClientRect();
			const contentRect = parentWin.content.getBoundingClientRect();
			const popupW = Math.max(120, Math.round(lastTargetW));
			const popupH = Math.max(44, Math.round(lastTargetH));
			// Anchor borderless WS_POPUP (such as Studio's FILE backstage overlay) at the
			// parent content origin instead of centering it as a separate decorated window.
			let left = Math.round(contentRect.left - wsRect.left);
			let top = Math.round(contentRect.top - wsRect.top);
			if (wsRect.width > 0) {
				left = Math.max(0, Math.min(left, Math.max(0, Math.round(wsRect.width - popupW))));
			}
			if (wsRect.height > 0) {
				top = Math.max(0, Math.min(top, Math.max(0, Math.round(wsRect.height - popupH))));
			}
			overlay.style.left = `${left}px`;
			overlay.style.top = `${top}px`;
			overlay.style.width = `${popupW}px`;
			overlay.style.height = `${popupH}px`;
		};

		lastTargetW = Math.max(120, Math.round(initClientW));
		lastTargetH = Math.max(44, Math.round(initClientH + initMenuBarH));
		let recenterSet = ownedSecondaryRecenterers.get(parentWin);
		if (!recenterSet) {
			recenterSet = new Set();
			ownedSecondaryRecenterers.set(parentWin, recenterSet);
		}
		recenterSet.add(positionOverlay);
		queueMicrotask(positionOverlay);

		const parentObserver = new MutationObserver(() => {
			if (!closed && !parentWin.element.isConnected) {
				closed = true;
				ownedSecondaryRecenterers.get(parentWin)?.delete(positionOverlay);
				parentObserver.disconnect();
				overlay.remove();
			}
		});
		if (parentWin.element.parentNode) {
			parentObserver.observe(parentWin.element.parentNode, { childList: true });
		}

		return {
			container: hostContainer,
			setTitle(): void {
				// Borderless popups have no host titlebar.
			},
			setClientSize(width: number, height: number, menuBarHeight: number): void {
				if (closed) return;
				lastTargetW = Math.max(120, Math.round(width));
				lastTargetH = Math.max(44, Math.round(height)) + Math.max(0, Math.round(menuBarHeight));
				positionOverlay();
			},
			focus(): void {
				if (!closed) {
					syncZIndex();
				}
			},
			close(): void {
				if (closed) return;
				closingFromGuest = true;
				closed = true;
				ownedSecondaryRecenterers.get(parentWin)?.delete(positionOverlay);
				parentObserver.disconnect();
				overlay.remove();
				if (!closingFromGuest) {
					onUserClose();
				}
			},
		};
	}

	let recenterOverParent: (() => void) | null = null;

	const fallbackIcon = getWindowsEraIcon(resolveWin32IconEra(osProfile), 'executable');
	const dlgWin = resolveWin32HostApi(api).openWindow({
		title: initTitle,
		appId: isOwnedPopup ? spec.id : `${spec.id}-dialog`,
		icon: iconUrl(spec.icon ?? fallbackIcon),
		width: initClientW + 2,
		height: initClientH + initMenuBarH + 32,
		minWidth: Math.min(initClientW, 160),
		minHeight: Math.min(initClientH + initMenuBarH, 60),
		position: 'center',
		resizable: isResizable,
		render: (win: DesktopWindow) => {
			win.content.replaceChildren(hostContainer);
			return () => {
				closed = true;
				if (recenterOverParent) {
					ownedSecondaryRecenterers.get(parentWin)?.delete(recenterOverParent);
					recenterOverParent = null;
				}
				if (!closingFromGuest) {
					onUserClose();
				}
			};
		},
	});
	if (isToolWindow) {
		dlgWin.element.classList.add('vo-win32-toolwindow');
		dlgWin.element.dataset.win32Toolwindow = 'true';
	}
	dlgWin.setTransientFor(parentWin);

	if (isOwnedPopup) {
		recenterOverParent = (): void => {
			if (closed) return;
			const parentEl = parentWin.element;
			const parentW = parentEl.offsetWidth || Math.round(parentEl.getBoundingClientRect().width);
			const parentH = parentEl.offsetHeight || Math.round(parentEl.getBoundingClientRect().height);
			if (parentW <= 0 || parentH <= 0) return;
			const parentL = Number.parseFloat(parentEl.style.left);
			const parentT = Number.parseFloat(parentEl.style.top);
			const baseL = Number.isFinite(parentL) ? parentL : parentEl.offsetLeft;
			const baseT = Number.isFinite(parentT) ? parentT : parentEl.offsetTop;
			const dlgW = lastTargetW || dlgWin.element.offsetWidth;
			const dlgH = lastTargetH || dlgWin.element.offsetHeight;
			const nextL = Math.max(0, Math.round(baseL + (parentW - dlgW) / 2));
			const nextT = Math.max(0, Math.round(baseT + (parentH - dlgH) / 2));
			dlgWin.setBounds(nextL, nextT, dlgW, dlgH);
		};
		let set = ownedSecondaryRecenterers.get(parentWin);
		if (!set) {
			set = new Set();
			ownedSecondaryRecenterers.set(parentWin, set);
		}
		set.add(recenterOverParent);
	}

	const applyClientSize = (width: number, height: number, menuBarHeight: number, initial: boolean): void => {
		if (closed) return;
		const baseW = Math.max(120, Math.round(width));
		const baseH = Math.max(44, Math.round(height));
		const fitted = isPureCanvasPopup
			? { width: baseW, height: baseH }
			: measureRenderedOverflow(hostContainer, baseW, baseH);
		const { frameW, frameH } = measureDesktopFrameChrome(dlgWin);
		const targetW = fitted.width + frameW;
		const targetH = fitted.height + Math.max(0, Math.round(menuBarHeight)) + frameH;
		lastTargetW = targetW;
		lastTargetH = targetH;
		dlgWin.setSize(targetW, targetH, { initial });
		if (initial && recenterOverParent) {
			recenterOverParent();
		}
	};

	queueMicrotask(() => {
		applyClientSize(initClientW, initClientH, initMenuBarH, true);
	});

	return {
		container: hostContainer,
		setTitle(title: string): void {
			if (!closed && title.trim().length > 0) {
				dlgWin.setTitle(title.trim());
			}
		},
		setClientSize(width: number, height: number, menuBarHeight: number, initial: boolean): void {
			applyClientSize(width, height, menuBarHeight, initial);
		},
		focus(): void {
			if (!closed) {
				dlgWin.focus();
			}
		},
		close(): void {
			if (closed) return;
			closingFromGuest = true;
			closed = true;
			dlgWin.close();
		},
	};
}

function isAbortError(err: unknown): boolean {
	return err instanceof DOMException && err.name === 'AbortError';
}

interface HostWindowSyncController {
	attachKernel(kernel: Pick<X86HleKernel, 'resizePrimaryWindow'>): void;
	onWindowTree(tree: Win32WindowTreeSnapshot): void;
	syncHostSizeNow?(): void;
	sawPrimaryWindow(): boolean;
	dispose(): void;
}

function createHostWindowSync(
	win: DesktopWindow,
	stage: HTMLElement,
	getRenderer: () => Win32HtmlRenderer | null,
	spec: { minWidth?: number; minHeight?: number; onAllWindowsClosed?: () => void },
): HostWindowSyncController {
	let activeKernel: Pick<X86HleKernel, 'resizePrimaryWindow'> | null = null;
	let sawWindow = false;
	let lastPrimaryHwnd = 0;
	let lastPrimaryThickFrame = true;
	let lastPrimaryPureCanvas = false;
	let lastPrimaryExplicitSize = false;
	let lastGuestW = 0;
	let lastGuestH = 0;
	let lastMenuBarH = 0;
	let lastHintsKey = '';
	let lastSentHostW = 0;
	let lastSentHostH = 0;
	let resizePending = false;
	let queuedResize = false;
	let disposed = false;
	let resizeObserver: ResizeObserver | null = null;
	ensureWin32RunnerControlStyles();

	const measureFrameChrome = (): { frameW: number; frameH: number } => {
		const outerRect = win.element.getBoundingClientRect();
		const innerEl = stage.clientWidth > 0 ? stage : win.content;
		const innerRect = innerEl.getBoundingClientRect();
		const outerW = outerRect.width > 0 ? outerRect.width : win.element.offsetWidth;
		const outerH = outerRect.height > 0 ? outerRect.height : win.element.offsetHeight;
		const innerW = innerRect.width > 0 ? innerRect.width : innerEl.clientWidth;
		const innerH = innerRect.height > 0 ? innerRect.height : innerEl.clientHeight;
		const frameW = outerW > innerW && innerW > 0 ? Math.round(outerW - innerW) : 2;
		const frameH = outerH > innerH && innerH > 0 ? Math.round(outerH - innerH) : 32;
		return { frameW, frameH };
	};

	let lastOwnedPopupPositionsKey = '';
	const pushStageSizeToGuest = (force = false): void => {
		if (disposed) return;
		recenterOwnedSecondaryWindows(win);
		if (!activeKernel || !lastPrimaryThickFrame || lastPrimaryHwnd === 0) return;
		if (lastPrimaryPureCanvas && lastPrimaryExplicitSize) return;
		const rect = stage.getBoundingClientRect();
		const stageW = Math.round(rect.width);
		const stageH = Math.round(rect.height);
		if (stageW < 16 || stageH < 16) return;
		const menuBarH = getRenderer()?.getPrimaryMenuBarHeight() ?? lastMenuBarH;
		const targetW = Math.max(1, stageW);
		const targetH = Math.max(1, stageH - menuBarH);
		if (!force && targetW === lastSentHostW && targetH === lastSentHostH) return;
		if (targetW === lastGuestW && targetH === lastGuestH) return;
		if (resizePending) {
			if (targetW !== lastSentHostW || targetH !== lastSentHostH) {
				queuedResize = true;
			}
			return;
		}
		lastSentHostW = targetW;
		lastSentHostH = targetH;
		resizePending = true;
		queuedResize = false;
		void activeKernel.resizePrimaryWindow(targetW, targetH).finally(() => {
			resizePending = false;
			if (queuedResize && !disposed) {
				queuedResize = false;
				pushStageSizeToGuest();
			}
		});
	};

	const winResizeFallback = (): void => {
		pushStageSizeToGuest();
	};
	if (typeof ResizeObserver !== 'undefined') {
		resizeObserver = new ResizeObserver(() => {
			pushStageSizeToGuest();
		});
		resizeObserver.observe(stage);
		resizeObserver.observe(win.element, { box: 'border-box' });
	}
	const ownerWin = stage.ownerDocument?.defaultView ?? (typeof window !== 'undefined' ? window : null);
	ownerWin?.addEventListener('resize', winResizeFallback);

	return {
		attachKernel(kernel: Pick<X86HleKernel, 'resizePrimaryWindow'>): void {
			activeKernel = kernel;
			pushStageSizeToGuest();
		},
		onWindowTree(tree: Win32WindowTreeSnapshot): void {
			const currentPrimary =
				lastPrimaryHwnd !== 0 ? tree.windows.find((w) => w.hwnd === lastPrimaryHwnd) : undefined;
			const keepCurrent =
				currentPrimary &&
				currentPrimary.visible &&
				currentPrimary.parentHwnd === 0 &&
				!isHelperWin32Window(currentPrimary);
			const primary = keepCurrent ? currentPrimary : selectPrimaryWin32Window(tree.windows);
			if (!primary) {
				if (sawWindow && tree.windows.length === 0 && !disposed) {
					if (spec.onAllWindowsClosed) {
						spec.onAllWindowsClosed();
					} else {
						win.close();
					}
				}
				return;
			}

			const isFirstAppearance = !sawWindow || primary.hwnd !== lastPrimaryHwnd;
			sawWindow = true;
			lastPrimaryHwnd = primary.hwnd;

			const title = primary.text.trim();
			if (isCleanWin32Title(title)) {
				win.setTitle(title);
			}

			const rawClientW = Math.max(1, Math.round(primary.clientRect.right - primary.clientRect.left));
			const rawClientH = Math.max(1, Math.round(primary.clientRect.bottom - primary.clientRect.top));
			const measuredMenuBarH = getRenderer()?.getPrimaryMenuBarHeight() ?? 0;
			const menuBarH = primary.menu && primary.menu.items.length > 0 ? (measuredMenuBarH > 0 ? measuredMenuBarH : 19) : 0;
			const isThickFrame = (primary.style & WS_THICKFRAME) !== 0;
			const isPureCanvas = primary.children.length === 0;
			let clientW = rawClientW;
			let clientH = rawClientH;
			if (!isThickFrame && primary.children.length > 0) {
				let maxChildRight = 0;
				let maxChildBottom = 0;
				for (const child of primary.children) {
					if (!child.visible) continue;
					if (child.rect.right > maxChildRight && child.rect.right <= rawClientW + 48) {
						maxChildRight = Math.ceil(child.rect.right);
					}
					if (child.rect.bottom > maxChildBottom && child.rect.bottom <= rawClientH + 48) {
						maxChildBottom = Math.ceil(child.rect.bottom);
					}
				}
				if (maxChildRight >= rawClientW - 3) {
					clientW = Math.max(rawClientW, maxChildRight + 6);
				}
				if (maxChildBottom >= rawClientH - 2) {
					clientH = Math.max(rawClientH, maxChildBottom + 4);
				}
			}
			const guestSizeChanged = clientW !== lastGuestW || clientH !== lastGuestH || menuBarH !== lastMenuBarH;

			const hasExplicitSize = primary.hasExplicitSize === true;
			lastPrimaryThickFrame = isThickFrame;
			lastPrimaryPureCanvas = isPureCanvas;
			lastPrimaryExplicitSize = hasExplicitSize;
			lastGuestW = clientW;
			lastGuestH = clientH;
			lastMenuBarH = menuBarH;

			const fallbackMinW = hasExplicitSize ? Math.min(spec.minWidth ?? 240, clientW) : (spec.minWidth ?? 240);
			const fallbackMinH = hasExplicitSize ? Math.min(spec.minHeight ?? 180, clientH) : (spec.minHeight ?? 180);
			const minW = Math.max(
				120,
				Math.round(primary.minWidth ?? (isThickFrame || isPureCanvas ? fallbackMinW : clientW)),
			);
			const minH = Math.max(
				60,
				Math.round(
					(primary.minHeight ?? (isThickFrame || isPureCanvas ? fallbackMinH : clientH)) +
						menuBarH,
				),
			);
			const hintsKey = `${minW}x${minH}`;
			if (hintsKey !== lastHintsKey) {
				lastHintsKey = hintsKey;
				win.setGeometryHints({
					baseWidth: 0,
					baseHeight: 0,
					minWidth: minW,
					minHeight: minH,
					widthInc: 1,
					heightInc: 1,
				});
			}

			if (!isThickFrame || (isFirstAppearance && hasExplicitSize && isPureCanvas)) {
				// Fit the host vibeOS window tightly to the guest client + menu bar
				// for fixed-size apps and on first appearance of single-canvas apps that
				// specify an explicit initial size (e.g. Solitaire, FreeCell, 3D Pinball, DOOM).
				if (isFirstAppearance || guestSizeChanged) {
					const { frameW, frameH } = measureFrameChrome();
					win.setSize(clientW + frameW, clientH + menuBarH + frameH, { initial: isFirstAppearance });
				}
			} else if (isThickFrame && isFirstAppearance) {
				// Resizable Win32 apps (including restored multi-child frameworks like Qt /
				// Roblox Studio whose snapshot records an explicit initial geometry): sync the
				// host stage size into the guest so the primary window and child chain fill the viewport.
				pushStageSizeToGuest(true);
			}

			const ownedPopupPositionsKey = tree.windows
				.filter(
					(w) =>
						w.visible &&
						w.parentHwnd === primary.hwnd &&
						(w.style & 0x4000_0000) === 0 &&
						(w.style & 0x8000_0000) !== 0,
				)
				.map((w) => `${w.hwnd}:${Math.round(w.rect.left)},${Math.round(w.rect.top)}`)
				.join('|');
			if (ownedPopupPositionsKey !== lastOwnedPopupPositionsKey || guestSizeChanged) {
				lastOwnedPopupPositionsKey = ownedPopupPositionsKey;
				recenterOwnedSecondaryWindows(win);
			}
		},
		syncHostSizeNow(): void {
			pushStageSizeToGuest(true);
		},
		sawPrimaryWindow(): boolean {
			return sawWindow;
		},
		dispose(): void {
			disposed = true;
			queuedResize = false;
			if (resizeObserver) {
				resizeObserver.disconnect();
				resizeObserver = null;
			}
			ownerWin?.removeEventListener('resize', winResizeFallback);
			activeKernel = null;
		},
	};
}

export {
	createEmbeddedStageResizeSync,
	type EmbeddedStageResizeResult,
	type EmbeddedStageResizeSyncHandle,
	type EmbeddedStageResizeSyncOptions,
} from '../nt/x86hle/htmlRenderer';

function domKeyToWin32Vk(ev: KeyboardEvent): number {
	const k = ev.key;
	if (k === 'Enter') return 0x0d;
	if (k === 'Backspace') return 0x08;
	if (k === 'Tab') return 0x09;
	if (k === 'Escape') return 0x1b;
	if (k === 'ArrowLeft') return 0x25;
	if (k === 'ArrowUp') return 0x26;
	if (k === 'ArrowRight') return 0x27;
	if (k === 'ArrowDown') return 0x28;
	if (k === 'Delete') return 0x2e;
	if (k === 'Home') return 0x24;
	if (k === 'End') return 0x23;
	if (k === 'PageUp') return 0x21;
	if (k === 'PageDown') return 0x22;
	if (k.length === 1) {
		const code = k.toUpperCase().charCodeAt(0);
		if (code >= 0x20 && code <= 0x7e) return code;
	}
	return ev.keyCode || 0;
}

interface MountedConhostView {
	render(snapshot?: ConhostSnapshot): void;
	setTitle(title: string): void;
	focus(): void;
	dispose(): void;
}

function mountWin32ConhostView(options: {
	hostEl: HTMLElement;
	win: DesktopWindow;
	hleKernel: X86HleKernel;
	style: 'classic' | 'win11-terminal';
	initialTitle: string;
	onTitleChange?: (title: string) => void;
}): MountedConhostView {
	const { hostEl, win, hleKernel, style, initialTitle, onTitleChange } = options;
	const conhost = hleKernel.win32.conhost;
	const isWin11 = style === 'win11-terminal';
	const palette = isWin11 ? CAMPBELL_PALETTE_16 : VGA_PALETTE_16;
	const bgDefault = palette[0];
	const fontFamily = isWin11
		? "'Cascadia Mono', 'Consolas', 'Lucida Console', 'Courier New', monospace"
		: "'Consolas', 'Lucida Console', 'Courier New', monospace";
	const fontSize = 14;
	const lineHeight = 18;

	hostEl.innerHTML = '';
	hostEl.style.display = 'flex';
	hostEl.style.flexDirection = 'column';
	hostEl.style.width = '100%';
	hostEl.style.height = '100%';
	hostEl.style.background = isWin11 ? '#1c1c1c' : bgDefault;
	hostEl.style.overflow = 'hidden';

	let tabTitleEl: HTMLElement | null = null;
	if (isWin11) {
		const tabBar = document.createElement('div');
		tabBar.style.display = 'flex';
		tabBar.style.alignItems = 'flex-end';
		tabBar.style.gap = '4px';
		tabBar.style.height = '34px';
		tabBar.style.padding = '4px 8px 0 8px';
		tabBar.style.background = 'rgba(32, 32, 32, 0.94)';
		tabBar.style.backdropFilter = 'blur(20px)';
		tabBar.style.borderBottom = '1px solid rgba(255, 255, 255, 0.08)';
		tabBar.style.userSelect = 'none';
		tabBar.style.flexShrink = '0';

		const activeTab = document.createElement('div');
		activeTab.style.display = 'flex';
		activeTab.style.alignItems = 'center';
		activeTab.style.gap = '8px';
		activeTab.style.height = '30px';
		activeTab.style.padding = '0 10px 0 12px';
		activeTab.style.background = '#0c0c0c';
		activeTab.style.color = '#f2f2f2';
		activeTab.style.fontFamily = "'Segoe UI Variable', 'Segoe UI', sans-serif";
		activeTab.style.fontSize = '12px';
		activeTab.style.borderRadius = '8px 8px 0 0';
		activeTab.style.border = '1px solid rgba(255, 255, 255, 0.08)';
		activeTab.style.borderBottom = 'none';
		activeTab.style.maxWidth = '240px';

		const glyph = document.createElement('span');
		glyph.textContent = '>_';
		glyph.style.fontFamily = fontFamily;
		glyph.style.fontSize = '11px';
		glyph.style.fontWeight = '700';
		glyph.style.color = '#cccccc';
		glyph.style.background = '#1f1f1f';
		glyph.style.padding = '1px 4px';
		glyph.style.borderRadius = '3px';

		tabTitleEl = document.createElement('span');
		tabTitleEl.textContent = initialTitle || 'Command Prompt';
		tabTitleEl.style.overflow = 'hidden';
		tabTitleEl.style.textOverflow = 'ellipsis';
		tabTitleEl.style.whiteSpace = 'nowrap';

		const closeBtn = document.createElement('button');
		closeBtn.type = 'button';
		closeBtn.textContent = '×';
		closeBtn.title = 'Close Tab';
		closeBtn.style.background = 'transparent';
		closeBtn.style.border = 'none';
		closeBtn.style.color = '#b0b0b0';
		closeBtn.style.cursor = 'pointer';
		closeBtn.style.fontSize = '14px';
		closeBtn.style.lineHeight = '1';
		closeBtn.style.padding = '0 2px';
		closeBtn.addEventListener('click', () => win.close());

		activeTab.append(glyph, tabTitleEl, closeBtn);
		tabBar.appendChild(activeTab);
		hostEl.appendChild(tabBar);
	}

	const viewport = document.createElement('div');
	viewport.tabIndex = 0;
	viewport.style.position = 'relative';
	viewport.style.flex = '1';
	viewport.style.width = '100%';
	viewport.style.height = '100%';
	viewport.style.background = bgDefault;
	viewport.style.outline = 'none';
	viewport.style.overflow = 'hidden';
	viewport.style.cursor = 'text';
	viewport.style.padding = isWin11 ? '8px 10px' : '4px 6px';
	viewport.style.boxSizing = 'border-box';

	const canvas = document.createElement('canvas');
	canvas.style.display = 'block';
	canvas.style.width = '100%';
	canvas.style.height = '100%';
	viewport.appendChild(canvas);
	hostEl.appendChild(viewport);

	const ctx = canvas.getContext('2d');
	let cellWidth = 8.4;
	if (ctx) {
		ctx.font = `${fontSize}px ${fontFamily}`;
		const measured = ctx.measureText('M').width;
		if (measured > 4 && measured < 20) {
			cellWidth = measured;
		}
	}

	let disposed = false;
	let cursorBlinkOn = true;
	let focused = true;
	let scrollOffsetOverride: number | null = null;
	let lastRenderedVersion = -1;

	const paint = (snap?: ConhostSnapshot): void => {
		if (disposed || !ctx) return;
		const s = snap ?? conhost.getSnapshot();
		const dpr = Math.max(1, window.devicePixelRatio || 1);
		const rect = viewport.getBoundingClientRect();
		const padX = isWin11 ? 20 : 12;
		const padY = isWin11 ? 16 : 8;
		const availW = Math.max(160, Math.floor(rect.width - padX));
		const availH = Math.max(90, Math.floor(rect.height - padY));

		const targetW = Math.round(availW * dpr);
		const targetH = Math.round(availH * dpr);
		if (canvas.width !== targetW || canvas.height !== targetH) {
			canvas.width = targetW;
			canvas.height = targetH;
		}

		ctx.save();
		ctx.scale(dpr, dpr);
		ctx.fillStyle = bgDefault;
		ctx.fillRect(0, 0, availW, availH);
		ctx.font = `${fontSize}px ${fontFamily}`;
		ctx.textBaseline = 'top';

		const topRow =
			scrollOffsetOverride !== null
				? Math.max(0, Math.min(s.windowTop, scrollOffsetOverride))
				: s.windowTop;
		const visRows = Math.min(s.rows, s.bufferRows - topRow);

		for (let r = 0; r < visRows; r++) {
			const bufRow = topRow + r;
			const rowStart = bufRow * s.cols;
			const py = r * lineHeight;

			let c = 0;
			while (c < s.cols) {
				const attr = s.attrs[rowStart + c] & 0xff;
				const fgIdx = attr & 0x0f;
				const bgIdx = (attr >>> 4) & 0x0f;
				let runEnd = c + 1;
				while (runEnd < s.cols && (s.attrs[rowStart + runEnd] & 0xff) === attr) {
					runEnd++;
				}

				const px = c * cellWidth;
				const runW = (runEnd - c) * cellWidth;
				if (bgIdx !== 0) {
					ctx.fillStyle = palette[bgIdx] ?? bgDefault;
					ctx.fillRect(px, py, Math.ceil(runW), lineHeight);
				}

				let text = '';
				let hasNonSpace = false;
				for (let k = c; k < runEnd; k++) {
					const ch = s.chars[rowStart + k];
					if (ch !== 0x20 && ch !== 0) hasNonSpace = true;
					text += String.fromCharCode(ch || 0x20);
				}
				if (hasNonSpace) {
					ctx.fillStyle = palette[fgIdx] ?? palette[7];
					ctx.fillText(text, px, py + 2);
				}
				c = runEnd;
			}
		}

		// Blinking cursor
		if (s.cursorVisible && cursorBlinkOn && s.cursorY >= topRow && s.cursorY < topRow + visRows) {
			const cx = s.cursorX * cellWidth;
			const cy = (s.cursorY - topRow) * lineHeight;
			const cursorH = Math.max(2, Math.round((lineHeight * Math.max(10, s.cursorSize)) / 100));
			const cursorFg = palette[s.attributes & 0x0f] ?? palette[7];
			ctx.fillStyle = cursorFg;
			ctx.fillRect(cx, cy + lineHeight - cursorH, Math.max(2, Math.ceil(cellWidth)), cursorH);
		}

		ctx.restore();
		lastRenderedVersion = s.version;
	};

	const syncResize = (): void => {
		if (disposed) return;
		const rect = viewport.getBoundingClientRect();
		const padX = isWin11 ? 20 : 12;
		const padY = isWin11 ? 16 : 8;
		const availW = Math.max(160, rect.width - padX);
		const availH = Math.max(90, rect.height - padY);
		const cols = Math.max(40, Math.floor(availW / cellWidth));
		const rows = Math.max(10, Math.floor(availH / lineHeight));
		if (cols !== conhost.width || rows !== conhost.visibleRows) {
			conhost.resize(cols, rows);
		}
		paint();
	};

	const onKeyDown = (ev: KeyboardEvent): void => {
		if (disposed) return;
		if (ev.key === 'Shift' || ev.key === 'Control' || ev.key === 'Alt' || ev.key === 'Meta') {
			return;
		}
		// Copy buffer text on Ctrl+Shift+C
		if (ev.ctrlKey && ev.shiftKey && (ev.key === 'C' || ev.key === 'c')) {
			ev.preventDefault();
			const txt = conhost.getVisibleText();
			void navigator.clipboard?.writeText?.(txt).catch(() => undefined);
			return;
		}
		// Paste on Ctrl+V / Ctrl+Shift+V
		if (ev.ctrlKey && !ev.altKey && (ev.key === 'v' || ev.key === 'V')) {
			ev.preventDefault();
			void navigator.clipboard
				?.readText?.()
				.then((text) => {
					if (!disposed && text) {
						scrollOffsetOverride = null;
						conhost.feedInput(text);
						paint();
					}
				})
				.catch(() => undefined);
			return;
		}

		ev.preventDefault();
		ev.stopPropagation();
		scrollOffsetOverride = null;
		cursorBlinkOn = true;
		conhost.handleKeyDown(ev.key, domKeyToWin32Vk(ev), ev.ctrlKey, ev.altKey, ev.shiftKey);
		paint();
	};

	const onPaste = (ev: ClipboardEvent): void => {
		if (disposed) return;
		const text = ev.clipboardData?.getData('text/plain');
		if (!text) return;
		ev.preventDefault();
		scrollOffsetOverride = null;
		conhost.feedInput(text);
		paint();
	};

	const onWheel = (ev: WheelEvent): void => {
		if (disposed) return;
		const delta = Math.sign(ev.deltaY) * 3;
		const base = scrollOffsetOverride ?? conhost.windowTop;
		const next = Math.max(0, Math.min(conhost.windowTop, base + delta));
		scrollOffsetOverride = next === conhost.windowTop ? null : next;
		paint();
	};

	const onPointerDown = (): void => {
		viewport.focus();
	};

	const onFocus = (): void => {
		focused = true;
		cursorBlinkOn = true;
		paint();
	};

	const onBlur = (): void => {
		focused = false;
		cursorBlinkOn = true;
		paint();
	};

	viewport.addEventListener('keydown', onKeyDown);
	viewport.addEventListener('paste', onPaste);
	viewport.addEventListener('wheel', onWheel, { passive: true });
	viewport.addEventListener('pointerdown', onPointerDown);
	viewport.addEventListener('focus', onFocus);
	viewport.addEventListener('blur', onBlur);

	const resizeObserver =
		typeof ResizeObserver !== 'undefined'
			? new ResizeObserver(() => {
					syncResize();
				})
			: null;
	resizeObserver?.observe(viewport);

	const blinkTimer = window.setInterval(() => {
		if (disposed) return;
		if (focused) {
			cursorBlinkOn = !cursorBlinkOn;
			paint();
		} else if (conhost.version !== lastRenderedVersion) {
			paint();
		}
	}, 530);

	conhost.setCallbacks({
		onUpdate: (snap) => {
			scrollOffsetOverride = null;
			paint(snap);
		},
		onTitleChange: (title) => {
			if (disposed) return;
			const clean = title.trim() || initialTitle;
			if (tabTitleEl) tabTitleEl.textContent = clean;
			win.setTitle(isWin11 ? 'Windows Terminal' : clean);
			onTitleChange?.(clean);
		},
	});

	requestAnimationFrame(() => {
		if (disposed) return;
		syncResize();
		viewport.focus();
	});

	return {
		render: (snap) => paint(snap),
		setTitle: (title) => {
			if (tabTitleEl) tabTitleEl.textContent = title;
		},
		focus: () => viewport.focus(),
		dispose: () => {
			disposed = true;
			window.clearInterval(blinkTimer);
			resizeObserver?.disconnect();
			viewport.removeEventListener('keydown', onKeyDown);
			viewport.removeEventListener('paste', onPaste);
			viewport.removeEventListener('wheel', onWheel);
			viewport.removeEventListener('pointerdown', onPointerDown);
			viewport.removeEventListener('focus', onFocus);
			viewport.removeEventListener('blur', onBlur);
			conhost.setCallbacks({});
		},
	};
}

function win32SurfaceBgForProfile(profile?: Win32CompatProfile): string {
	if (profile === 'win11' || profile === 'win10' || profile === 'win81' || profile === 'win7') {
		return '#f0f0f0';
	}
	if (profile === 'winxp') return '#ece9d8';
	return '#d4d0c8';
}

let cachedAppPreviewCatalog: AppPreviewCatalog | null = null;
let appPreviewCatalogPromise: Promise<AppPreviewCatalog | null> | null = null;
const warmSnapshotMemCache = new Map<string, DecodedAppSnapshot>();
const warmSnapshotInFlight = new Map<string, Promise<DecodedAppSnapshot | null>>();
const appRuntimePrefetchInFlight = new Map<string, Promise<void>>();
const appRuntimePrefetchedKeys = new Set<string>();

function ensureAppPreviewCatalogWarmed(): Promise<AppPreviewCatalog | null> {
	if (cachedAppPreviewCatalog) {
		return Promise.resolve(cachedAppPreviewCatalog);
	}
	if (appPreviewCatalogPromise) {
		return appPreviewCatalogPromise;
	}
	appPreviewCatalogPromise = fetchAppPreviewCatalog()
		.then((cat) => {
			if (cat) {
				cachedAppPreviewCatalog = cat;
			} else {
				appPreviewCatalogPromise = null;
			}
			return cat;
		})
		.catch(() => {
			appPreviewCatalogPromise = null;
			return null;
		});
	return appPreviewCatalogPromise;
}

function fetchWarmAppSnapshotCached(
	appId: string,
	snapshotUrl: string,
	signal?: AbortSignal,
): Promise<DecodedAppSnapshot | null> {
	const key = `${appId.trim().toLowerCase()}|${snapshotUrl}`;
	const cached = warmSnapshotMemCache.get(key);
	if (cached) return Promise.resolve(cached);
	const inFlight = warmSnapshotInFlight.get(key);
	if (inFlight) return inFlight;
	const pending = fetchWarmAppSnapshot(appId, {
		snapshotUrl,
		signal,
		fetchImpl: (url, init) => fetchWithAppBundle(String(url), init),
	})
		.then((snap) => {
			if (snap) {
				warmSnapshotMemCache.set(key, snap);
			}
			return snap;
		})
		.catch(() => null)
		.finally(() => {
			warmSnapshotInFlight.delete(key);
		});
	warmSnapshotInFlight.set(key, pending);
	return pending;
}

export interface PrefetchAppRuntimeOptions {
	osId?: string;
	versionId?: string;
	compatProfile?: Win32CompatProfile;
	exeName?: string;
	companionPaths?: readonly string[];
}

// Pre-warm an app's .vsnap.br snapshot, .vapp.br/catalog binary, AOT .wasm.br modules,
// PE stub registry, and preview image in a single parallel wave with in-flight deduplication.
export function prefetchAppRuntimeBundle(
	appId: string,
	options?: PrefetchAppRuntimeOptions,
): Promise<void> {
	if (typeof fetch !== 'function') return Promise.resolve();
	const cleanId = appId.trim().toLowerCase();
	if (!cleanId) return Promise.resolve();
	const dedupKey = `${cleanId}|${options?.osId ?? ''}|${options?.versionId ?? ''}|${options?.compatProfile ?? ''}|${options?.exeName ?? ''}`;
	if (appRuntimePrefetchedKeys.has(dedupKey)) return Promise.resolve();
	const existing = appRuntimePrefetchInFlight.get(dedupKey);
	if (existing) return existing;

	const run = (async () => {
		// a portable app version with a launch bundle (src/nt/appBundles.ts) warms in one
		// request under the key openPortableVapp opens
		const versionKey = options?.versionId ?? options?.osId ?? options?.compatProfile;
		if ((options?.osId || options?.versionId) && versionKey && (await openAppBundle(`vapp-${cleanId}@${versionKey}`))) {
			appRuntimePrefetchedKeys.add(dedupKey);
			return;
		}
		const inboxKey = WIN32_COMMAND_TO_INBOX_KEY[cleanId];
		const inboxTemplate = inboxKey ? PROFILE_INBOX_APPS[inboxKey] : undefined;
		const resolvedExeName = options?.exeName ?? inboxTemplate?.exeName;
		const resolvedCompanions = [
			...(options?.companionPaths ?? []),
			...(inboxTemplate?.companionPaths ?? []),
		].map(basenameOf);
		const aotCandidates = [
			cleanId,
			...(resolvedExeName ? [resolvedExeName] : []),
			...resolvedCompanions,
		];

		const tasks: Promise<unknown>[] = [
			defaultAotWasmLoader.prefetchAotModulesParallel(aotCandidates),
			getPeStubRegistry().catch(() => null),
			ensureAppPreviewCatalogWarmed().then((cat) => {
				const entry = lookupAppPreviewEntryFromCatalog(cat, [
					cleanId,
					...(resolvedExeName ? [resolvedExeName] : []),
				]);
				if (!entry) return;
				const subTasks: Promise<unknown>[] = [];
				const snapUrl = entry.vsnapUrl ?? entry.snapshotUrl;
				if (snapUrl) {
					subTasks.push(fetchWarmAppSnapshotCached(entry.appId, snapUrl));
				}
				return Promise.allSettled(subTasks);
			}),
		];

		// Warm catalog binary + companion DLLs for inbox/profile apps.
		if (resolvedExeName) {
			const targetProfile =
				options?.compatProfile ??
				getActiveWin32CompatOverride() ??
				inboxTemplate?.defaultProfile ??
				'winxp';
			tasks.push(
				getKernel()
					.then((vibeKernel) =>
						Promise.allSettled([
							tryLoadCatalogBinaryForProfile(vibeKernel.fs, targetProfile, resolvedExeName),
							...resolvedCompanions.map((dll) =>
								tryLoadCatalogBinaryForProfile(vibeKernel.fs, targetProfile, dll),
							),
						]),
					)
					.catch(() => null),
			);
		}

		// Warm portable .manifest.json.br + exact-SHA256 AOT .wasm.br + .vapp.br HTTP cache.
		if (options?.osId || options?.versionId || (!inboxTemplate && !resolvedExeName)) {
			tasks.push(
				fetchPortableAppManifest(cleanId)
					.then((manifest) => {
						const ver = selectPortableAppVersion(
							manifest,
							options?.osId ?? options?.compatProfile ?? getActiveWin32CompatOverride() ?? 'win2k',
							options?.versionId,
						);
						const peSha256s = ver.files
							.filter((f) => f.role === 'exe' || f.role === 'dll')
							.map((f) => f.sha256)
							.filter(Boolean);
						const subTasks: Promise<unknown>[] = [];
						if (peSha256s.length > 0) {
							subTasks.push(defaultAotWasmLoader.prefetchAotSha256sParallel(peSha256s));
						}
						if (manifest.vappUrl) {
							subTasks.push(
								fetch(manifest.vappUrl, { mode: 'cors' })
									.then((res) => (res.ok ? res.arrayBuffer() : null))
									.catch(() => null),
							);
						}
						return Promise.allSettled(subTasks);
					})
					.catch(() => null),
			);
		}

		await Promise.allSettled(tasks);
		appRuntimePrefetchedKeys.add(dedupKey);
	})().finally(() => {
		appRuntimePrefetchInFlight.delete(dedupKey);
	});

	appRuntimePrefetchInFlight.set(dedupKey, run);
	return run;
}

// Warm app-previews.json.br, aot-index.json.br, and pe-stubs.json.br in parallel on startup
// so window launches resolve dimensions, AOT WASM tables, and PE stubs with zero extra round-trips.
if (typeof window !== 'undefined' && typeof fetch === 'function') {
	void Promise.allSettled([
		ensureAppPreviewCatalogWarmed(),
		defaultAotWasmLoader.loadIndex(),
		getPeStubRegistry(),
		loadAppBundleIndex(),
	]);
}

const APP_PREVIEW_ID_ALIASES: Readonly<Record<string, string>> = {
	moviemaker: 'movie-maker',
	devcpp: 'dev-cpp',
	sndvol: 'sndvol32',
	'blender-204': 'blender',
	'blender-160': 'blender',
	ski32: 'skifree',
	doukutsu: 'cavestory',
	minesweeper: 'winmine',
	solitaire: 'sol',
	hearts: 'mshearts',
	calculator: 'calc',
	paint: 'mspaint',
	pbrush: 'mspaint',
	wmplayer: 'mplay32',
	idag: 'idafree',
	write: 'wordpad',
	regedt32: 'regedit',
	command: 'cmd',
	powershell: 'cmd',
	pwsh: 'cmd',
	clipbook: 'clipbrd',
	fileman: 'winfile',
};

function normalizePreviewLookupKeys(raw: string): string[] {
	const clean = raw.trim().toLowerCase();
	if (!clean) return [];
	const keys: string[] = [];
	const push = (k: string): void => {
		if (k && !keys.includes(k)) keys.push(k);
	};
	const base = basenameOf(clean);
	const noExt = base.replace(/\.(exe|com)$/i, '');
	push(clean);
	push(base);
	push(noExt);

	const stripped = noExt.replace(
		/^(vapp-|win95-|win98-|winme-|winnt4-|win2k-|winxp-|win7-|win81-|win10-|win11-|win31-|win32-|game-)/,
		'',
	);
	push(stripped);
	const alias = APP_PREVIEW_ID_ALIASES[stripped] ?? APP_PREVIEW_ID_ALIASES[noExt];
	if (alias) push(alias);
	return keys;
}

function lookupAppPreviewEntryFromCatalog(
	catalog: AppPreviewCatalog | null,
	candidates: readonly (string | undefined)[],
): AppPreviewCatalogEntry | null {
	if (!catalog?.entries) return null;
	for (const candidate of candidates) {
		if (!candidate) continue;
		for (const key of normalizePreviewLookupKeys(candidate)) {
			const entry = catalog.entries[key];
			if (entry) return entry;
		}
	}
	return null;
}

function lookupCachedAppPreview(
	candidates: readonly (string | undefined)[],
): AppPreviewCatalogEntry | null {
	return lookupAppPreviewEntryFromCatalog(cachedAppPreviewCatalog, candidates);
}

function pickPreviewTitle(preview: AppPreviewCatalogEntry, fallbackTitle: string): string {
	const rawTitle = preview.title?.trim() ?? '';
	const hasUsableTitle =
		rawTitle.length > 0 &&
		isCleanWin32Title(rawTitle) &&
		!/^loading\b/i.test(rawTitle) &&
		rawTitle.toLowerCase() !== 'dialog';
	if (hasUsableTitle) return rawTitle;
	const displayName = preview.displayName?.trim() ?? '';
	return displayName || fallbackTitle;
}

function resolvePreviewWindowMeta(
	preview: AppPreviewCatalogEntry | null,
	fallback: {
		title: string;
		width: number;
		height: number;
		minWidth: number;
		minHeight: number;
	},
): {
	title: string;
	width: number;
	height: number;
	minWidth: number;
	minHeight: number;
} {
	if (!preview) return fallback;
	const title = pickPreviewTitle(preview, fallback.title);
	const width =
		typeof preview.width === 'number' && preview.width >= 64
			? Math.round(preview.width)
			: fallback.width;
	const height =
		typeof preview.height === 'number' && preview.height >= 48
			? Math.round(preview.height)
			: fallback.height;
	return {
		title,
		width,
		height,
		minWidth: Math.min(fallback.minWidth, width),
		minHeight: Math.min(fallback.minHeight, height),
	};
}

type Win32LaunchPreviewLayer = LiveWin32PreviewController;

function createWin32LaunchPreviewLayer(options: {
	win: DesktopWindow;
	profile?: Win32CompatProfile;
	preview: AppPreviewCatalogEntry | null;
	lookupCandidates: readonly (string | undefined)[];
	fallbackTitle: string;
	onLateTitle?: (title: string) => void;
}): Win32LaunchPreviewLayer {
	const live = createWin32LivePreview({
		win: options.win,
		profile: options.profile,
		preview: options.preview,
		lookupCandidates: options.lookupCandidates,
		fallbackTitle: options.fallbackTitle,
		onLateTitle: options.onLateTitle,
	});

	if (!options.preview && !cachedAppPreviewCatalog && options.lookupCandidates.length > 0) {
		void ensureAppPreviewCatalogWarmed().then((cat) => {
			if (live.isDismissed() || !cat) return;
			const lateEntry = lookupAppPreviewEntryFromCatalog(cat, options.lookupCandidates);
			if (lateEntry) {
				live.hydrateFromCatalogEntry(lateEntry, true);
			}
		});
	}

	return live;
}

interface Win32WorkerSessionContext {
	api: DesktopAPI;
	win: DesktopWindow;
	renderer: Win32HtmlRenderer;
	hostSync: HostWindowSyncController;
	ntKernel: NtKernel;
	vibeFs: NtFsLike;
	compatProfile: Win32CompatProfile | undefined;
	// profile whose registry hives the page's prefix manager mounted for this launch
	hiveProfile: Win32CompatProfile | undefined;
	title: string;
	exeName: string;
	files: Record<string, Uint8Array>;
	commandLine: string;
	args: readonly string[];
	cwd: string;
	pid: number;
	snapshot?: DecodedAppSnapshot;
	hleSnapshot?: HleSnapshot;
	bootExeByteLength?: number;
	env?: Record<string, string>;
	memoryMb?: number;
	maxMemoryMb?: number;
	studioViewportHost?: MountedRobloxStudioViewportHost | null;
	resolveDllBytes?: (dllName: string) => Promise<Uint8Array | null>;
	isShellLauncherStub: boolean;
	stderrChunks: string[];
	sessionShutdown?: (flags: number) => void;
	onBootProgress?: (p: { phase: string; done: number; total: number }) => void;
	onWorkerLoaded?: (info: { subsystem: number; is64Bit: boolean; restoredFromSnapshot: boolean; loadMs: number }) => void;
	onRobloxAuthResult?: (res: {
		uri: string;
		delivered: boolean;
		pipeName?: string;
		buildIdentifier?: string;
		bytesWritten?: number;
		reason?: string;
	}) => void;
	onRobloxTestModeLaunchEvent?: (event: RobloxStudioTestModeLaunchEvent) => void;
	onRobloxStudioLaunchPlace?: (placeId: string, title: string) => void;
	isDisposed(): boolean;
	pushTree(tree: Win32WindowTreeSnapshot): void;
	dismissPreview(): void;
	previewLayer?: LiveWin32PreviewController;
	closeImmediately(): void;
	showError(heading: string, err: unknown): void;
}

// A GUI program in its own worker (src/dom/win32SessionWorker.ts): one core per program,
// so a busy guest never stalls the desktop. The exit rules match the page-thread path.
export function buildRobloxTestModeClientUrl(event: RobloxStudioTestModeLaunchEvent): string {
	const rawBase = (event.baseUrl ?? 'https://roblox.int.eli.gift').replace(/\/+$/, '');
	const url = new URL(`${rawBase}/play`);
	url.searchParams.set('FFlagDebugLocalRccServerConnection', 'True');
	url.searchParams.set('parentSessionGuid', event.parentSessionGuid);
	url.searchParams.set('instanceId', event.instanceId);
	url.searchParams.set('port', String(event.port ?? 53640));
	if (event.localPlaceFile) {
		url.searchParams.set('localPlaceFile', event.localPlaceFile);
	}
	if (event.task) {
		url.searchParams.set('task', event.task);
	}
	if (event.channel) {
		url.searchParams.set('channel', event.channel);
	}
	return url.toString();
}

interface ActiveRobloxTestModeSession {
	instanceId: string;
	baseUrl: string;
	clientWindow: DesktopWindow | null;
	stop: () => void;
}

function startRobloxTestModeSession(
	api: DesktopAPI,
	event: RobloxStudioTestModeLaunchEvent,
	icon: string,
	onStopped: (instanceId: string) => void,
	ntKernel: NtVfsReaderLike | null = null,
): ActiveRobloxTestModeSession {
	const baseUrl = (event.baseUrl ?? 'https://roblox.int.eli.gift').replace(/\/+$/, '');
	let stopped = false;
	let clientWindow: DesktopWindow | null = null;
	let handoffStop: (() => Promise<void>) | null = null;

	const title = event.task
		? `Roblox Test Mode (${event.task})`
		: 'Roblox Test Mode';

	// Read Studio's real -localPlaceFile from the guest NT VFS, upload it to
	// rcc_rooms (/rcc/places -> /rcc/rooms -> /rcc/rooms/<id>/join), and launch
	// the real WebClient.wasm client at /play-frame.
	void handoffStudioPlaceToWebClient(event, {
		ntKernel,
		fetchImpl: (input, init) => {
			const hdrs: Record<string, string> = {};
			if (init?.headers) {
				if (init.headers instanceof Headers) {
					init.headers.forEach((v, k) => {
						hdrs[k] = v;
					});
				} else if (Array.isArray(init.headers)) {
					for (const [k, v] of init.headers) hdrs[k] = v;
				} else {
					Object.assign(hdrs, init.headers);
				}
			}
			return stompFetch(String(input), {
				method: init?.method,
				headers: hdrs,
				body: init?.body ?? undefined,
			});
		},
		fallbackPlace: 'baseplate',
	})
		.then((res: RobloxClientHandoffResult) => {
			if (stopped) {
				void res.stop();
				return;
			}
			handoffStop = res.stop;
			if (!res.ok || !res.playFrameUrl) {
				console.warn('[roblox-test-mode] WebClient.wasm handoff failed:', res);
				return;
			}
			console.info(
				'[roblox-test-mode] WebClient.wasm ready (room=%s place=%s instances=%d fallback=%s)',
				res.room?.id,
				res.room?.place,
				res.join?.instanceCount ?? 0,
				String(Boolean(res.usedFallbackPlace)),
			);
			clientWindow = resolveWin32HostApi(api).openWebApp(title, res.playFrameUrl, icon, 1080, 720);
		})
		.catch((err) => {
			console.warn('[roblox-test-mode] WebClient.wasm handoff error:', err);
		});

	const stop = (): void => {
		if (stopped) return;
		stopped = true;
		onStopped(event.instanceId);
		if (handoffStop) {
			const fn = handoffStop;
			handoffStop = null;
			void fn();
		}
		if (clientWindow) {
			try {
				clientWindow.close();
			} catch {
				// Window may already be closed by the user.
			}
			clientWindow = null;
		}
	};

	return {
		instanceId: event.instanceId,
		baseUrl,
		get clientWindow() {
			return clientWindow;
		},
		stop,
	};
}

export type RobloxStudioQogreDispatch =
	| QogrePointerDispatch
	| QogreWheelDispatch
	| QogreKeyDispatch;

export interface RobloxStudioViewportHostOptions extends RobloxViewportBridgeOptions {
	devicePixelRatio?: number;
	initialRect?: QOgreWidgetRect;
	onQogreDispatch?: (dispatch: RobloxStudioQogreDispatch) => void;
	onToolboxDrop?: (dispatch: ToolboxDropDispatch) => void;
}

export interface MountedRobloxStudioViewportHost {
	readonly bridge: RobloxViewportBridge;
	readonly dragController: ToolboxDragController;
	readonly overlay: HTMLElement | null;
	readonly disposed: boolean;
	alignToQOgreWidget: (rect?: QOgreWidgetRect, dpr?: number) => OverlayCanvasRect;
	forwardPointerEvent: (event: DomPointerEventLike) => QogrePointerDispatch | null;
	forwardWheelEvent: (event: DomWheelEventLike) => QogreWheelDispatch | null;
	forwardKeyEvent: (event: DomKeyEventLike) => QogreKeyDispatch | null;
	beginToolboxDrag: (
		bytes: Uint8Array,
		kind: StudioAssetKind,
		point: { x: number; y: number },
		assetId?: number,
	) => ToolboxDragSnapshot;
	updateToolboxDrag: (point: { x: number; y: number }) => ToolboxDragSnapshot;
	commitToolboxDrop: (point?: { x: number; y: number }) => ToolboxDropDispatch;
	cancelToolboxDrag: (reason?: string) => ToolboxDragSnapshot;
	handleToolboxDrop: (
		bytes: Uint8Array,
		kind: StudioAssetKind,
		point: { x: number; y: number },
		assetId?: number,
	) => ToolboxDropDispatch;
	dispose: () => void;
}

export function createRobloxStudioViewportHost(
	stage: HTMLElement | null,
	options: RobloxStudioViewportHostOptions = {},
): MountedRobloxStudioViewportHost {
	const bridge = new RobloxViewportBridge({
		baseUrl: options.baseUrl,
		fetchImpl: options.fetchImpl ?? ((url, init) => stompFetch(String(url), init as Parameters<typeof stompFetch>[1])),
		scheduleFlush: options.scheduleFlush,
		maxBatchSize: options.maxBatchSize,
		onError: options.onError,
	});
	const dragController = new ToolboxDragController();
	let disposed = false;
	let currentRect: QOgreWidgetRect = options.initialRect ?? { x: 0, y: 0, width: 1024, height: 640 };
	let currentDpr = options.devicePixelRatio ?? (typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
	let currentOverlayRect: OverlayCanvasRect = computeOverlayRect(currentRect, currentDpr);

	const overlay: HTMLElement | null =
		stage && typeof document !== 'undefined' && typeof document.createElement === 'function'
			? document.createElement('div')
			: null;

	const applyOverlayStyle = (rect: OverlayCanvasRect): void => {
		if (!overlay) return;
		overlay.style.position = 'absolute';
		overlay.style.left = `${rect.cssLeft}px`;
		overlay.style.top = `${rect.cssTop}px`;
		overlay.style.width = `${rect.cssWidth}px`;
		overlay.style.height = `${rect.cssHeight}px`;
		overlay.style.display = rect.visible ? 'block' : 'none';
		overlay.dataset.pixelWidth = String(rect.pixelWidth);
		overlay.dataset.pixelHeight = String(rect.pixelHeight);
		overlay.dataset.visible = String(rect.visible);
	};

	const readQogreRect = (): QOgreWidgetRect => {
		if (!stage) return currentRect;
		const qogreEl =
			stage.querySelector<HTMLElement>('[data-qogre-widget]') ??
			stage.querySelector<HTMLElement>('.w32-client');
		const target = qogreEl ?? stage;
		if (typeof target.getBoundingClientRect !== 'function') return currentRect;
		const r = target.getBoundingClientRect();
		const stageRect = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
		const x = stageRect ? r.left - stageRect.left : r.left;
		const y = stageRect ? r.top - stageRect.top : r.top;
		if (r.width > 0 && r.height > 0) {
			return { x, y, width: r.width, height: r.height };
		}
		return currentRect;
	};

	const canvasRectOf = () => ({
		left: currentOverlayRect.cssLeft,
		top: currentOverlayRect.cssTop,
		width: Math.max(1, currentOverlayRect.cssWidth),
		height: Math.max(1, currentOverlayRect.cssHeight),
	});

	const qogreSizeOf = () => ({
		width: Math.max(1, currentOverlayRect.cssWidth),
		height: Math.max(1, currentOverlayRect.cssHeight),
	});

	const alignToQOgreWidget = (rect?: QOgreWidgetRect, dpr?: number): OverlayCanvasRect => {
		if (rect) currentRect = rect;
		else currentRect = readQogreRect();
		if (dpr !== undefined && Number.isFinite(dpr) && dpr > 0) currentDpr = dpr;
		currentOverlayRect = bridge.computeOverlayRect(currentRect, currentDpr);
		applyOverlayStyle(currentOverlayRect);
		return currentOverlayRect;
	};

	const forwardPointerEvent = (event: DomPointerEventLike): QogrePointerDispatch | null => {
		if (disposed) return null;
		const dispatch = translatePointerEvent(event, canvasRectOf(), qogreSizeOf(), currentDpr);
		options.onQogreDispatch?.(dispatch);
		return dispatch;
	};

	const forwardWheelEvent = (event: DomWheelEventLike): QogreWheelDispatch | null => {
		if (disposed) return null;
		const dispatch = translateWheelEvent(event, canvasRectOf(), qogreSizeOf(), currentDpr);
		options.onQogreDispatch?.(dispatch);
		return dispatch;
	};

	const forwardKeyEvent = (event: DomKeyEventLike): QogreKeyDispatch | null => {
		if (disposed) return null;
		const dispatch = translateKeyEvent(event);
		options.onQogreDispatch?.(dispatch);
		return dispatch;
	};

	const beginToolboxDrag = (
		bytes: Uint8Array,
		kind: StudioAssetKind,
		point: { x: number; y: number },
		assetId?: number,
	): ToolboxDragSnapshot => {
		const payload = buildStudioMimePayload(bytes, kind, assetId);
		const mapped = mapCanvasPointerToQogre(point, canvasRectOf(), qogreSizeOf(), currentDpr);
		return dragController.beginDrag(payload, mapped);
	};

	const updateToolboxDrag = (point: { x: number; y: number }): ToolboxDragSnapshot => {
		const mapped = mapCanvasPointerToQogre(point, canvasRectOf(), qogreSizeOf(), currentDpr);
		return dragController.updateDrag(mapped);
	};

	const commitToolboxDrop = (point?: { x: number; y: number }): ToolboxDropDispatch => {
		const mapped = point
			? mapCanvasPointerToQogre(point, canvasRectOf(), qogreSizeOf(), currentDpr)
			: undefined;
		const dispatch = dragController.commitDrop(mapped);
		options.onToolboxDrop?.(dispatch);
		return dispatch;
	};

	const cancelToolboxDrag = (reason = 'cancelled'): ToolboxDragSnapshot => {
		return dragController.cancelDrag(reason);
	};

	const handleToolboxDrop = (
		bytes: Uint8Array,
		kind: StudioAssetKind,
		point: { x: number; y: number },
		assetId?: number,
	): ToolboxDropDispatch => {
		if (dragController.getState() === 'dragging') {
			dragController.cancelDrag('replaced');
		}
		beginToolboxDrag(bytes, kind, point, assetId);
		return commitToolboxDrop(point);
	};

	const onPointerDown = (ev: PointerEvent): void => {
		forwardPointerEvent({
			kind: 'press',
			clientX: ev.clientX,
			clientY: ev.clientY,
			button: ev.button,
			buttons: ev.buttons,
			shiftKey: ev.shiftKey,
			ctrlKey: ev.ctrlKey,
			altKey: ev.altKey,
			metaKey: ev.metaKey,
		});
	};
	const onPointerMove = (ev: PointerEvent): void => {
		forwardPointerEvent({
			kind: 'move',
			clientX: ev.clientX,
			clientY: ev.clientY,
			button: ev.button,
			buttons: ev.buttons,
			shiftKey: ev.shiftKey,
			ctrlKey: ev.ctrlKey,
			altKey: ev.altKey,
			metaKey: ev.metaKey,
		});
	};
	const onPointerUp = (ev: PointerEvent): void => {
		forwardPointerEvent({
			kind: 'release',
			clientX: ev.clientX,
			clientY: ev.clientY,
			button: ev.button,
			buttons: ev.buttons,
			shiftKey: ev.shiftKey,
			ctrlKey: ev.ctrlKey,
			altKey: ev.altKey,
			metaKey: ev.metaKey,
		});
	};
	const onWheel = (ev: WheelEvent): void => {
		forwardWheelEvent({
			clientX: ev.clientX,
			clientY: ev.clientY,
			deltaX: ev.deltaX,
			deltaY: ev.deltaY,
			deltaMode: ev.deltaMode,
			buttons: ev.buttons,
			shiftKey: ev.shiftKey,
			ctrlKey: ev.ctrlKey,
			altKey: ev.altKey,
			metaKey: ev.metaKey,
		});
	};
	const onKeyDown = (ev: KeyboardEvent): void => {
		forwardKeyEvent({
			kind: 'press',
			key: ev.key,
			code: ev.code,
			repeat: ev.repeat,
			shiftKey: ev.shiftKey,
			ctrlKey: ev.ctrlKey,
			altKey: ev.altKey,
			metaKey: ev.metaKey,
		});
	};
	const onKeyUp = (ev: KeyboardEvent): void => {
		forwardKeyEvent({
			kind: 'release',
			key: ev.key,
			code: ev.code,
			repeat: ev.repeat,
			shiftKey: ev.shiftKey,
			ctrlKey: ev.ctrlKey,
			altKey: ev.altKey,
			metaKey: ev.metaKey,
		});
	};

	if (overlay && stage) {
		overlay.className = 'roblox-qogre-viewport-overlay';
		overlay.dataset.schemaVersion = STUDIO_VIEWPORT_SCHEMA_VERSION;
		overlay.dataset.graphicsMode = String(STUDIO_GRAPHICS_MODE_NO_GRAPHICS);
		overlay.tabIndex = 0;
		overlay.style.pointerEvents = 'none';
		applyOverlayStyle(currentOverlayRect);
		overlay.addEventListener('pointerdown', onPointerDown);
		overlay.addEventListener('pointermove', onPointerMove);
		overlay.addEventListener('pointerup', onPointerUp);
		overlay.addEventListener('wheel', onWheel, { passive: true });
		overlay.addEventListener('keydown', onKeyDown);
		overlay.addEventListener('keyup', onKeyUp);
		stage.appendChild(overlay);
	}

	const dispose = (): void => {
		if (disposed) return;
		disposed = true;
		if (dragController.getState() === 'dragging') {
			dragController.cancelDrag('disposed');
		}
		bridge.dispose();
		if (overlay) {
			overlay.removeEventListener('pointerdown', onPointerDown);
			overlay.removeEventListener('pointermove', onPointerMove);
			overlay.removeEventListener('pointerup', onPointerUp);
			overlay.removeEventListener('wheel', onWheel);
			overlay.removeEventListener('keydown', onKeyDown);
			overlay.removeEventListener('keyup', onKeyUp);
			overlay.remove();
		}
	};

	return {
		bridge,
		dragController,
		overlay,
		get disposed() {
			return disposed;
		},
		alignToQOgreWidget,
		forwardPointerEvent,
		forwardWheelEvent,
		forwardKeyEvent,
		beginToolboxDrag,
		updateToolboxDrag,
		commitToolboxDrop,
		cancelToolboxDrag,
		handleToolboxDrop,
		dispose,
	};
}

function startWin32WorkerSession(ctx: Win32WorkerSessionContext): {
	stop: () => void;
	detachRenderer: () => void;
	session: Win32SessionWorker;
} {
	const { api, win, renderer, hostSync, ntKernel, compatProfile } = ctx;
	let delegatedToShell = false;
	let sessionRef: Win32SessionWorker | null = null;
	const wv2Host = createWin32WebView2Host(renderer.container, {
		onNavigationStarting: (controllerId, uri) => {
			sessionRef?.post({ type: 'win32-call', method: '__webview2Event', args: ['nav-start', controllerId, uri] });
		},
		onNavigationCompleted: (controllerId, uri, isSuccess, statusCode, webErrorStatus) => {
			sessionRef?.post({
				type: 'win32-call',
				method: '__webview2Event',
				args: ['nav-complete', controllerId, uri, isSuccess, statusCode, webErrorStatus ?? 0],
			});
		},
		onWebMessageFromPage: (controllerId, message, isJson) => {
			sessionRef?.post({
				type: 'win32-call',
				method: '__webview2Event',
				args: ['web-message', controllerId, message, isJson],
			});
		},
		onLaunchingExternalUriScheme: (controllerId, uri, initiatingOrigin, isUserInitiated) => {
			sessionRef?.post({
				type: 'win32-call',
				method: '__webview2Event',
				args: ['external-uri', controllerId, uri, initiatingOrigin, isUserInitiated],
			});
		},
	});
	const fileCopies: Record<string, ArrayBuffer> = {};
	for (const [name, data] of Object.entries(ctx.files)) fileCopies[name] = data.slice().buffer;
	const handleExit = (exitCode: number, stderr: string, stdout: string, instructions: number): void => {
		if (ctx.isDisposed()) return;
		if ((delegatedToShell && !hostSync.sawPrimaryWindow()) || (exitCode === 0 && hostSync.sawPrimaryWindow())) {
			ctx.closeImmediately();
			return;
		}
		if (exitCode === 0 && !stderr.trim()) {
			console.info('[win32] %s exited 0 without a window after %d instructions', ctx.exeName, instructions);
			ctx.closeImmediately();
			return;
		}
		const extra = stderr.trim() || stdout.trim();
		ctx.showError(
			`${ctx.title} exited`,
			new Error(
				extra
					? `${ctx.exeName} exited with code ${exitCode}\n\n${extra}`
					: `${ctx.exeName} exited with code ${exitCode} after ${instructions} instructions.`,
			),
		);
	};
	const session = new Win32SessionWorker(
		{
			compatProfile,
			prefix: ntKernel.objectManager.prefix,
			hives: ctx.hiveProfile
				? getDefaultPrefixManager()
						.getMemoryHives(ctx.hiveProfile)
						.map((h) => ({ mountPoint: h.mountPoint, bytes: h.bytes.slice().buffer }))
				: [],
			exeName: ctx.exeName,
			files: fileCopies,
			commandLine: ctx.commandLine,
			args: ctx.args.length > 0 ? [...ctx.args] : undefined,
			cwd: ctx.cwd,
			pid: ctx.pid,
			snapshot: ctx.snapshot,
			hleSnapshot: ctx.hleSnapshot,
			bootExeByteLength: ctx.bootExeByteLength,
			env: ctx.env,
			memoryMb: ctx.memoryMb,
			maxMemoryMb: ctx.maxMemoryMb,
			resolvesDlls: !!ctx.resolveDllBytes,
			maxWallMs: 14,
		},
		{
			fs: { kernel: ntKernel.fs, vibe: ctx.vibeFs },
			fileDialog: (req) =>
				handleWin32FileDialog(
					ntKernel,
					req as Parameters<typeof handleWin32FileDialog>[1],
					ctx.studioViewportHost ?? null,
				),
			fontDialog: (req) => openWin32FontDialog(api, req as Parameters<typeof openWin32FontDialog>[1], win, compatProfile),
			colorDialog: (req) => openWin32ColorDialog(api, req as Parameters<typeof openWin32ColorDialog>[1], win, compatProfile),
			shellExecute: (req) => {
				if (ctx.isDisposed()) return false;
				const ok = handleWin32ShellExecute(api, req as Parameters<typeof handleWin32ShellExecute>[1], compatProfile);
				if (ok) {
					delegatedToShell = true;
					if (ctx.isShellLauncherStub && !hostSync.sawPrimaryWindow()) queueMicrotask(() => ctx.closeImmediately());
				}
				return ok;
			},
			runDialog: (req) => openWin32RunDialog(api, ntKernel, req as Parameters<typeof openWin32RunDialog>[2], win, compatProfile),
			browseFolder: (req) => handleWin32BrowseFolder(ntKernel, req as Parameters<typeof handleWin32BrowseFolder>[1]),
			messageBox: (event) => {
				if (ctx.isDisposed()) return 1;
				ctx.dismissPreview();
				openWin32MessageBox(api, event as Parameters<typeof openWin32MessageBox>[1], win);
				return 1;
			},
			resolveDll: (name) => (ctx.resolveDllBytes ? ctx.resolveDllBytes(name) : Promise.resolve(null)),
			fetch: (url, init) => stompFetch(url, init as Parameters<typeof stompFetch>[1]),
			listProcesses: () => win32SystemProvider.listProcesses(),
			terminateProcess: (pid) => void win32SystemProvider.terminateProcess?.(pid),
		},
		(msg) => {
			if (ctx.isDisposed()) return;
			const rawType = (msg as { type: string }).type;
			if (rawType === 'webview2') {
				dispatchWorkerWebView2Message(
					wv2Host.adapter,
					msg as unknown as WorkerWebView2Message,
					(controllerId, requestId, resultJson) => {
						sessionRef?.post({
							type: 'win32-call',
							method: '__webview2Event',
							args: ['exec-result', controllerId, requestId, resultJson],
						});
					},
				);
				return;
			}
			if (rawType === 'boot-progress') {
				const p = msg as unknown as { phase: string; done: number; total: number };
				ctx.onBootProgress?.(p);
				return;
			}
			if (rawType === 'roblox-auth-result') {
				const res = msg as unknown as {
					uri: string;
					delivered: boolean;
					pipeName?: string;
					buildIdentifier?: string;
					bytesWritten?: number;
					reason?: string;
				};
				ctx.onRobloxAuthResult?.(res);
				return;
			}
			if (rawType === 'roblox-test-mode-launch') {
				const evMsg = msg as unknown as { event: RobloxStudioTestModeLaunchEvent };
				if (ctx.onRobloxTestModeLaunchEvent) {
					ctx.onRobloxTestModeLaunchEvent(evMsg.event);
				} else {
					notifyRobloxTestModeLaunch(evMsg.event);
				}
				return;
			}
			if (rawType === 'studio-launch-place') {
				const placeMsg = msg as unknown as { placeId?: string; title?: string };
				if (placeMsg.placeId) {
					ctx.onRobloxStudioLaunchPlace?.(String(placeMsg.placeId), String(placeMsg.title ?? ''));
				}
				return;
			}
			switch (msg.type) {
				case 'window-tree':
					ctx.pushTree(msg.tree);
					return;
				case 'framebuffer':
					renderer.updateFramebuffer(msg.hwnd, msg.width, msg.height, msg.rgba);
					if (!ctx.previewLayer || ctx.previewLayer.shouldDismissOnFramebuffer(msg.hwnd, msg.width, msg.height, msg.rgba)) {
						ctx.dismissPreview();
					}
					return;
				case 'audio':
					renderer.playAudioPcm(msg.sampleRate, msg.channels, msg.format, msg.pcm);
					return;
				case 'stderr':
					if (ctx.stderrChunks.length < 64) ctx.stderrChunks.push(msg.text);
					return;
				case 'shutdown':
					ctx.sessionShutdown?.(msg.flags);
					return;
				case 'message-box':
					ctx.dismissPreview();
					openWin32MessageBox(api, msg.event, win);
					return;
				case 'open-help':
					openWin32HtmlHelp(api, msg.req.helpFile, msg.req.command);
					return;
				case 'guest-exit':
					if (
						(delegatedToShell && !hostSync.sawPrimaryWindow()) ||
						(msg.exitCode === 0 && (hostSync.sawPrimaryWindow() || msg.reason === 'post-quit'))
					) {
						ctx.closeImmediately();
					}
					return;
				case 'loop-exit':
					handleExit(msg.result.exitCode, msg.result.stderr, msg.result.stdout, msg.result.instructions);
					return;
				case 'loaded':
					if (msg.restoredFromSnapshot && (!ctx.previewLayer || ctx.previewLayer.archetype !== 'notepadpp')) {
						ctx.dismissPreview();
					}
					ctx.onWorkerLoaded?.(msg);
					return;
				case 'error':
					ctx.showError(
						msg.stage === 'boot' ? `Failed to launch ${ctx.title}` : `Win32 runtime error in ${ctx.exeName}`,
						new Error(msg.message),
					);
					return;
			}
		},
	);
	sessionRef = session;
	const detachRenderer = renderer.attachToRemoteKernel((msg) => session.post(msg));
	hostSync.attachKernel({ resizePrimaryWindow: (w, h) => session.resizePrimaryWindow(w, h) });
	renderer.focusPrimaryWindow();
	return {
		stop: () => {
			wv2Host.dispose();
			session.stop();
		},
		detachRenderer,
		session,
	};
}

export function openEmulatedWin2kApp(
	api: DesktopAPI,
	spec: Win2kAppSpec,
	args: readonly string[] = [],
): DesktopWindow {
	const resolvedCompatProfile = spec.compatProfile ?? getActiveWin32CompatOverride();
	const sessionShutdown = activeWin32SessionShutdown;
	const exeBasenameForPreview = basenameOf(spec.exePath);
	const previewCandidates = [spec.id, exeBasenameForPreview, spec.title];
	const initialPreview = lookupCachedAppPreview(previewCandidates);
	const windowMeta = resolvePreviewWindowMeta(initialPreview, {
		title: spec.title,
		width: spec.width ?? 560,
		height: spec.height ?? 420,
		minWidth: spec.minWidth ?? Math.min(240, spec.width ?? 240),
		minHeight: spec.minHeight ?? Math.min(200, spec.height ?? 200),
	});
	const iconEra = resolveWin32IconEra(
		resolvedCompatProfile ?? (spec.source === 'win2k' ? 'win2k' : 'winxp'),
	);
	let currentIcon = iconUrl(
		spec.icon ?? getWindowsEraIcon(iconEra, inferWindowsEraIconRoleForExe(exeBasenameForPreview)),
	);
	return resolveWin32HostApi(api).openWindow({
		title: windowMeta.title,
		appId: spec.id,
		icon: currentIcon,
		width: windowMeta.width,
		height: windowMeta.height,
		minWidth: windowMeta.minWidth,
		minHeight: windowMeta.minHeight,
		resizable: true,
		render: (win: DesktopWindow) => {
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-runner';
			root.style.position = 'relative';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.overflow = 'hidden';
			root.style.background = win32SurfaceBgForProfile(resolvedCompatProfile);
			root.style.color = '#000000';
			root.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
			root.style.fontSize = '12px';

			const stage = document.createElement('div');
			stage.style.flex = '1';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.position = 'relative';
			stage.style.overflow = 'hidden';
			stage.style.display = 'block';

			const previewLayer = createWin32LaunchPreviewLayer({
				win,
				profile: resolvedCompatProfile,
				preview: initialPreview,
				lookupCandidates: previewCandidates,
				fallbackTitle: windowMeta.title,
			});

			root.append(stage, previewLayer.element);
			win.content.replaceChildren(root);

			const abortController = new AbortController();
			let disposed = false;
			const processHandle: LiveWin32ProcessHandle = registerLiveWin32Process({
				imageName: basenameOf(spec.exePath),
				windowTitle: spec.title,
				workingSetBytes: 6 * 1024 * 1024,
				terminate: () => win.close(),
			});
			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				winTheme: winThemeForProfile(resolvedCompatProfile),
				osProfile: resolvedCompatProfile,
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						const clean = title.trim();
						win.setTitle(clean);
						processHandle.updateTitle(clean);
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(
						api,
						win,
						{ ...spec, icon: currentIcon },
						'win2k',
						snap,
						onUserClose,
						resolvedCompatProfile,
					);
				},
			});
			stage.addEventListener('pointerdown', (ev) => {
				const target = ev.target as HTMLElement | null;
				if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
					return;
				}
				renderer?.focusPrimaryWindow();
			});
			let isConsoleApp = false;
			let detachRenderer: (() => void) | null = null;
			let conhostView: MountedConhostView | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			const stderrChunks: string[] = [];

			let stopRuntime = (): void => {};
			const closeImmediately = (): void => {
				if (disposed) return;
				disposed = true;
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
				win.close();
			};

			const hostSync = createHostWindowSync(win, stage, () => renderer, {
				...spec,
				onAllWindowsClosed: closeImmediately,
			});

			stopRuntime = (): void => {
				processHandle.unregister();
				hostSync.dispose();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (conhostView) {
					conhostView.dispose();
					conhostView = null;
				}
				if (detachRenderer) {
					detachRenderer();
					detachRenderer = null;
				}
				if (renderer) {
					renderer.destroy();
					renderer = null;
				}
			};

			const showError = (heading: string, err: unknown): void => {
				if (disposed) return;
				previewLayer.dismiss();
				stopRuntime();
				const { summary, detail } = formatError(err);

				const errorPane = document.createElement('div');
				errorPane.style.flex = '1';
				errorPane.style.display = 'flex';
				errorPane.style.flexDirection = 'column';
				errorPane.style.padding = '16px';
				errorPane.style.gap = '8px';
				errorPane.style.overflow = 'auto';
				errorPane.style.background = '#d4d0c8';
				errorPane.style.color = '#000000';
				errorPane.style.userSelect = 'text';

				const titleEl = document.createElement('div');
				titleEl.style.fontWeight = '700';
				titleEl.style.color = '#800000';
				titleEl.textContent = heading;

				const targetEl = document.createElement('div');
				targetEl.style.fontSize = '11px';
				targetEl.style.color = '#404040';
				targetEl.textContent = `Image path: ${spec.exePath}`;

				const msgEl = document.createElement('pre');
				msgEl.style.margin = '0';
				msgEl.style.padding = '8px';
				msgEl.style.background = '#ffffff';
				msgEl.style.borderTop = '1px solid #808080';
				msgEl.style.borderLeft = '1px solid #808080';
				msgEl.style.borderRight = '1px solid #ffffff';
				msgEl.style.borderBottom = '1px solid #ffffff';
				msgEl.style.whiteSpace = 'pre-wrap';
				msgEl.style.wordBreak = 'break-word';
				msgEl.style.fontFamily = 'monospace';
				msgEl.style.fontSize = '11px';
				const lines = [summary];
				if (stderrChunks.length > 0) {
					lines.push('', 'stderr:', stderrChunks.join(''));
				}
				if (detail) {
					lines.push('', detail);
				}
				msgEl.textContent = lines.join('\n');

				errorPane.append(titleEl, targetEl, msgEl);
				root.replaceChildren(errorPane);
			};

			const fetchChunk = async (url: string): Promise<Uint8Array> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				// Try direct HTTP/2 fetch first, falling back to Stomp/Wisp only if CORS blocks it.
				let response: Response;
				try {
					response = await fetch(url, { mode: 'cors', signal: abortController.signal });
					if (!response.ok) {
						throw new Error(`HTTP ${response.status}`);
					}
				} catch (directErr) {
					if (abortController.signal.aborted) throw directErr;
					response = await stompFetch(url, {
						headers: { 'Accept-Encoding': 'identity' },
						signal: abortController.signal,
					});
				}
				if (!response.ok) {
					throw new Error(`HTTP ${response.status} ${response.statusText || ''} fetching ${url}`.trim());
				}
				const bytes = new Uint8Array(await response.arrayBuffer());
				recordWin32NetworkTransfer(bytes.byteLength, 384);
				return bytes;
			};

			const boot = async (): Promise<void> => {
				try {
					const source = spec.source ?? 'winxp';
					const targetProfile: Win32CompatProfile =
						resolvedCompatProfile ?? (source === 'win2k' ? 'win2k' : 'winxp');
					const exeBasename = basenameOf(spec.exePath);
					const companionPaths = spec.companionPaths ? [...spec.companionPaths] : [];
					const companionNames = companionPaths.map(basenameOf);
					const launchArgs = args.filter((a) => a.length > 0);

					// Fire preview catalog, warm .vsnap.br snapshot, AOT .wasm.br prefetch/compile,
					// pe-stubs.json.br, kernel/hive init, and catalog binary/companion fetches all in parallel.
					// the launch bundle (src/nt/appBundles.ts) carries this launch's binaries,
					// snapshot and exact AOT modules in one request; the name-matched AOT prefetch
					// (every release's build of the exe) runs only without one
					const bundleOpen = openAppBundle(`${spec.id}@${targetProfile}`);
					const previewCatalogPromise = cachedAppPreviewCatalog
						? Promise.resolve(cachedAppPreviewCatalog)
						: ensureAppPreviewCatalogWarmed();
					void bundleOpen.then((hit) => {
						if (!hit) void defaultAotWasmLoader.prefetchAotModulesParallel([spec.id, exeBasename, ...companionNames]);
					});
					void getPeStubRegistry().catch(() => null);
					const warmSnapshotPromise =
						launchArgs.length === 0
							? previewCatalogPromise
									.then(async (cat) => {
										const entry = lookupAppPreviewEntryFromCatalog(cat, previewCandidates);
										const snapUrl = entry?.vsnapUrl ?? entry?.snapshotUrl;
										if (!entry || !snapUrl) return null;
										const snap = await fetchWarmAppSnapshotCached(
											entry.appId,
											snapUrl,
											abortController.signal,
										);
										return snap ? { entry, snap } : null;
									})
									.catch(() => null)
							: Promise.resolve(null);

					const [[ntKernel, catalogExeBytes, catalogCompanions]] = await Promise.all([
						getKernel().then((vibeKernel) =>
							Promise.all([
								initNtKernelForProfile(vibeKernel.fs, targetProfile),
								tryLoadCatalogBinaryForProfile(
									vibeKernel.fs,
									targetProfile,
									exeBasename,
									abortController.signal,
								),
								Promise.all(
									companionNames.map(async (name) => {
										const data = await tryLoadCatalogBinaryForProfile(
											vibeKernel.fs,
											targetProfile,
											name,
											abortController.signal,
										);
										return [name, data] as const;
									}),
								),
							]),
						),
						previewCatalogPromise,
					]);
					if (disposed || !renderer) return;

					const fallbackCatalogProfile: Win32CompatProfile =
						source === 'win2k' ? 'win2k' : 'winxp';
					const fallbackProfiles = catalogFallbackProfilesFor(targetProfile, fallbackCatalogProfile);
					const missingCompanionNames = catalogCompanions
						.filter(([, data]) => !data)
						.map(([name]) => name);

					let resolvedExeBytes = catalogExeBytes;
					let resolvedBinaryOsId: string = targetProfile;
					const [exeFallbackResults, companionFallbackResults] = await Promise.all([
						!resolvedExeBytes
							? Promise.allSettled(
									fallbackProfiles.map(async (fbProfile) => ({
										fbProfile,
										bytes: await tryLoadCatalogBinaryForProfile(
											ntKernel.fs,
											fbProfile,
											exeBasename,
											abortController.signal,
										),
									})),
								)
							: Promise.resolve(null),
						missingCompanionNames.length > 0
							? Promise.all(
									missingCompanionNames.map(async (name) => {
										const settled = await Promise.allSettled(
											fallbackProfiles.map((fbProfile) =>
												tryLoadCatalogBinaryForProfile(
													ntKernel.fs,
													fbProfile,
													name,
													abortController.signal,
												),
											),
										);
										for (const res of settled) {
											if (res.status === 'fulfilled' && res.value) {
												return [name, res.value] as const;
											}
										}
										return [name, null] as const;
									}),
								)
							: Promise.resolve([] as Array<readonly [string, Uint8Array | null]>),
					]);
					if (disposed || !renderer) return;

					if (!resolvedExeBytes && exeFallbackResults) {
						for (const res of exeFallbackResults) {
							if (res.status === 'fulfilled' && res.value.bytes) {
								resolvedExeBytes = res.value.bytes;
								resolvedBinaryOsId = res.value.fbProfile;
								break;
							}
						}
					}
					if (!resolvedExeBytes) {
						throw new Error(
							`Binary "${exeBasename}" was not found in the ${targetProfile} or fallback (${fallbackProfiles.join(', ')}) Brotli software catalog.`,
						);
					}
					if (!disposed) {
						const extractedIcon = extractPePrimaryIconDataUrl(resolvedExeBytes, { size: 32 });
						if (extractedIcon) {
							currentIcon = extractedIcon;
							win.setIcon(extractedIcon);
						}
					}
					const files: Record<string, Uint8Array> = { [exeBasename]: resolvedExeBytes };
					for (const [name, data] of catalogCompanions) {
						if (data) files[name] = data;
					}
					for (const [name, data] of companionFallbackResults) {
						if (data && !files[name]) files[name] = data;
					}
					const extracted = { exeName: exeBasename, files };

					const commandLine =
						launchArgs.length > 0
							? [extracted.exeName, ...launchArgs.map(quoteWinArg)].join(' ')
							: extracted.exeName;

					let revealedOnce = false;
					const treeSink = createCoalescedTreeSink(
						(tree) => {
							if (disposed || !renderer) return;
							renderer.renderWindowTree(tree);
							hostSync.onWindowTree(tree);
							if (tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								previewLayer.dismiss();
							}
						},
						(tree) => {
							if (!revealedOnce && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								revealedOnce = true;
								return true;
							}
							return false;
						},
					);

					let delegatedToShell = false;
					const isShellLauncherStub = /^(control|write)\.exe$/i.test(extracted.exeName);

					// GUI programs run in their own worker (src/dom/win32SessionWorker.ts), one core
					// each, so a busy guest never stalls the desktop; console programs stay here
					// because conhost renders straight from the kernel
					if (win32SessionWorkersEnabled() && peSubsystem(extracted.files[extracted.exeName]) === 2) {
						let warmSnap: DecodedAppSnapshot | undefined;
						if (launchArgs.length === 0) {
							const warm = await warmSnapshotPromise.catch(() => null);
							if (
								warm &&
								warm.snap.header.appId.toLowerCase() === warm.entry.appId.toLowerCase() &&
								warm.snap.header.osId.toLowerCase() === resolvedBinaryOsId.toLowerCase()
							) {
								warmSnap = warm.snap;
							}
						}
						const vibeFs = (await getKernel()).fs as unknown as NtFsLike;
						if (disposed || !renderer) return;
						const session = startWin32WorkerSession({
							api,
							win,
							renderer,
							hostSync,
							ntKernel,
							vibeFs,
							compatProfile: resolvedCompatProfile,
							hiveProfile: targetProfile,
							title: spec.title,
							exeName: extracted.exeName,
							files: extracted.files,
							commandLine,
							args: launchArgs,
							cwd: spec.cwd ?? (source === 'win2k' ? 'C:\\WINNT\\system32' : 'C:\\WINDOWS\\system32'),
							pid: processHandle.pid,
							snapshot: warmSnap,
							isShellLauncherStub,
							stderrChunks,
							sessionShutdown,
							isDisposed: () => disposed,
							pushTree: (tree) => treeSink.push(tree),
							dismissPreview: () => previewLayer.dismiss(),
							previewLayer,
							closeImmediately,
							showError,
						});
						detachRenderer = session.detachRenderer;
						stepLoopHandle = { stop: session.stop, isRunning: () => true };
						return;
					}

					const wv2Host = createWin32WebView2Host(stage);
					const hleKernel = await createMainThreadHleKernel({
						kernel: ntKernel,
						commandLine,
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						systemProvider: win32SystemProvider,
						webView2HostAdapter: wv2Host.adapter,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								treeSink.push(tree);
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								renderer.updateFramebuffer(hwnd, width, height, rgba);
								if (previewLayer.shouldDismissOnFramebuffer(hwnd, width, height, rgba)) {
									previewLayer.dismiss();
								}
							},
							onMessageBox: (event) => {
								if (!disposed) {
									previewLayer.dismiss();
									openWin32MessageBox(api, event, win);
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									openWin32HtmlHelp(api, helpFile, command);
								}
							},
							onFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32FileDialog(ntKernel, req);
							},
							onFontDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32FontDialog(api, req, win, resolvedCompatProfile);
							},
							onColorDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32ColorDialog(api, req, win, resolvedCompatProfile);
							},
							onShellExecute: (req) => {
								if (disposed) return false;
								const ok = handleWin32ShellExecute(api, req, resolvedCompatProfile, abortController.signal);
								if (ok) {
									delegatedToShell = true;
									if (isShellLauncherStub && !hostSync.sawPrimaryWindow()) {
										queueMicrotask(() => closeImmediately());
									}
								}
								return ok;
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32RunDialog(api, ntKernel, req, win, resolvedCompatProfile);
							},
							onBrowseFolder: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32BrowseFolder(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
							onExit: (exitCode, reason) => {
								if (disposed) return;
								if (
									isConsoleApp ||
									(delegatedToShell && !hostSync.sawPrimaryWindow()) ||
									(exitCode === 0 && (hostSync.sawPrimaryWindow() || reason === 'post-quit'))
								) {
									closeImmediately();
								}
							},
						},
					});

					await hleKernel.loadBundle({
						exeName: extracted.exeName,
						files: extracted.files,
						args: launchArgs.length > 0 ? [...launchArgs] : undefined,
						cwd: spec.cwd ?? (source === 'win2k' ? 'C:\\WINNT\\system32' : 'C:\\WINDOWS\\system32'),
					});
					if (disposed || !renderer) return;

					// Fast path: restore pre-warmed .vsnap.br snapshot if its OS matches the loaded binary.
					let restoredFromSnapshot = false;
					if (launchArgs.length === 0 && !hleKernel.is64Bit) {
						try {
							const warmResult = await warmSnapshotPromise;
							if (
								warmResult &&
								!disposed &&
								warmResult.snap.header.appId.toLowerCase() === warmResult.entry.appId.toLowerCase() &&
								warmResult.snap.header.osId.toLowerCase() === resolvedBinaryOsId.toLowerCase()
							) {
								restoreAppSnapshot(hleKernel, warmResult.snap);
								restoredFromSnapshot = true;
								previewLayer.dismiss();
							}
						} catch {
							// Fall back cleanly to cold boot.
						}
					}
					if (disposed || !renderer) return;

					isConsoleApp = !restoredFromSnapshot && hleKernel.loadedImage?.info.subsystem === 3 && !spec.preferGui;
					const promoteToGui = (tree?: ReturnType<X86HleKernel['getWindowTreeSnapshot']>): void => {
						if (!isConsoleApp || !renderer || !hleKernel) return;
						isConsoleApp = false;
						if (conhostView) {
							conhostView.dispose();
							conhostView = null;
						}
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						const snap = tree ?? hleKernel.getWindowTreeSnapshot();
						renderer.renderWindowTree(snap);
						hostSync.onWindowTree(snap);
						renderer.focusPrimaryWindow();
					};
					if (isConsoleApp) {
						const resolvedConsoleStyle: 'classic' | 'win11-terminal' =
							spec.consoleStyle ??
							(win.content.closest('.kd-profile-win11') ? 'win11-terminal' : 'classic');
						conhostView = mountWin32ConhostView({
							hostEl: stage,
							win,
							hleKernel,
							style: resolvedConsoleStyle,
							initialTitle: spec.title,
							onTitleChange: (title) => processHandle.updateTitle(title),
						});
						previewLayer.dismiss();
						const prevOnTree = hleKernel.win32.callbacks.onWindowTreeUpdate;
						hleKernel.win32.callbacks.onWindowTreeUpdate = (tree) => {
							if (isConsoleApp && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								promoteToGui(tree);
								return;
							}
							prevOnTree?.(tree);
						};
					} else {
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
						renderer.focusPrimaryWindow();
					}

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 4_000_000,
						maxWallMs: 12,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (
								isConsoleApp ||
								(delegatedToShell && !hostSync.sawPrimaryWindow()) ||
								(result.exitCode === 0 && hostSync.sawPrimaryWindow())
							) {
								closeImmediately();
								return;
							}
							// Windows says nothing when a program exits 0 without opening a window
							// (twunk_32.exe with no arguments, setup stubs, single-instance handoffs);
							// the console keeps the instruction count for anyone chasing an early bail.
							if (result.exitCode === 0 && !result.stderr.trim()) {
								console.info('[win32] %s exited 0 without a window after %d instructions', extracted.exeName, result.instructions);
								closeImmediately();
								return;
							}
							if (result.exitCode !== 0 || !hostSync.sawPrimaryWindow()) {
								const extra = result.stderr.trim() || result.stdout.trim();
								const msg = extra
									? `${extracted.exeName} exited with code ${result.exitCode}\n\n${extra}`
									: `${extracted.exeName} exited with code ${result.exitCode} after ${result.instructions} instructions.`;
								showError(`${spec.title} exited`, new Error(msg));
							}
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							showError(`Win32 runtime error in ${extracted.exeName}`, err);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					showError(`Failed to launch ${spec.title}`, err);
				}
			};

			void boot();

			return () => {
				disposed = true;
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

export function openEmulatedWinXpApp(
	api: DesktopAPI,
	spec: WinXpAppSpec,
	args: readonly string[] = [],
): DesktopWindow {
	let companionPaths = spec.companionPaths;
	if (
		spec.exePath.toLowerCase().endsWith('/pinball.exe') &&
		(!companionPaths || companionPaths.length === 0)
	) {
		companionPaths = [
			'Program Files/Windows NT/Pinball/WAVEMIX.INF',
			'Program Files/Windows NT/Pinball/PINBALL.DAT',
			'Program Files/Windows NT/Pinball/TABLE.BMP',
		];
	}
	return openEmulatedWin2kApp(api, { ...spec, companionPaths, source: spec.source ?? 'winxp' }, args);
}

const ROBLOX_STUDIO_AOT_INDEX_URL = '/roblox-studio/aot/aot-index.json';
const ROBLOX_STUDIO_PLACE_SNAPSHOTS_BASE_URL = '/roblox-studio/place-snapshots';
export const ROBLOX_STUDIO_DEFAULT_PLACE_ID = '95206881';

export function resolveRobloxStudioPlaceIdFromLaunch(
	extraArgs: readonly string[],
	search?: string,
): string | null {
	for (let i = 0; i < extraArgs.length; i++) {
		const arg = extraArgs[i] ?? '';
		if (/^(?:--|-)?start-?page$/i.test(arg)) return null;
		const eqMatch = /^(?:--|-)?placeId=(\d+)$/i.exec(arg);
		if (eqMatch) return eqMatch[1]!;
		if (/^(?:--|-)?placeId$/i.test(arg) && i + 1 < extraArgs.length) {
			const next = extraArgs[i + 1] ?? '';
			if (/^\d+$/.test(next)) return next;
		}
	}
	const rawSearch =
		search !== undefined
			? search
			: typeof globalThis.location?.search === 'string'
				? globalThis.location.search
				: '';
	if (rawSearch) {
		try {
			const params = new URLSearchParams(rawSearch);
			if (params.get('placeSnapshot') === '0') return null;
			const snap = (params.get('snapshot') ?? '').trim().toLowerCase();
			if (snap === 'sidebar' || snap === 'menu') return null;
			const pid = params.get('placeId')?.trim() ?? '';
			if (/^\d+$/.test(pid)) return pid;
		} catch {
			// Ignore malformed query string
		}
	}
	return ROBLOX_STUDIO_DEFAULT_PLACE_ID;
}

export function getRobloxStudioPlaceSnapshotManifestUrl(placeId: string): string {
	return `${ROBLOX_STUDIO_PLACE_SNAPSHOTS_BASE_URL}/${placeId}/studio-place-${placeId}.manifest.json`;
}

const ROBLOX_STUDIO_AUTH_SNAPSHOT_MANIFEST_URL =
	'/roblox-studio/auth-snapshot-sidebar-only/studio-auth-sidebar-only.manifest.json';
const ROBLOX_STUDIO_AUTH_SNAPSHOT_FALLBACK_URL =
	'/app-bundles/roblox-studio/auth-snapshot/studio-auth.manifest.json';
const ROBLOX_STUDIO_MENU_SNAPSHOT_MANIFEST_URL =
	'/app-bundles/roblox-studio/menu-snapshot/studio-menu.manifest.json';

interface MenuSnapshotLoadProgress {
	loadedBytes: number;
	totalBytes: number;
	chunksDone: number;
	chunksTotal: number;
	phase: 'manifest' | 'downloading' | 'decompressing';
}

async function fetchAndDecodeHleMenuSnapshot(
	manifestUrl: string,
	signal: AbortSignal,
	onProgress?: (progress: MenuSnapshotLoadProgress) => void,
): Promise<HleSnapshot | null> {
	if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
	onProgress?.({ loadedBytes: 0, totalBytes: 0, chunksDone: 0, chunksTotal: 0, phase: 'manifest' });

	let manifestRes: Response;
	try {
		manifestRes = await fetch(manifestUrl, { signal });
	} catch (err) {
		if (signal.aborted) throw err;
		return null;
	}
	if (!manifestRes.ok) return null;
	const ct = manifestRes.headers.get('content-type') ?? '';
	if (ct.includes('text/html')) return null;

	const manifest = (await manifestRes.json()) as HleSnapshotManifest & {
		chunkedCodec?: 'gzip-per-chunk';
		rawBytes?: number;
		bakedAt?: string;
		chunks: Array<HleSnapshotManifest['chunks'][number] & { sha256?: string }>;
	};
	if (
		!manifest ||
		(manifest.format !== 'HLE1' && manifest.format !== 'HLE2') ||
		!Array.isArray(manifest.chunks) ||
		manifest.chunks.length === 0 ||
		(manifest.codec !== 'gzip' && manifest.codec !== 'none')
	) {
		return null;
	}

	const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
	const manifestVersion = manifest.bakedAt ? manifest.bakedAt.replace(/[^0-9A-Za-z]/g, '') : '';
	const totalBytes = manifest.chunks.reduce((acc, c) => acc + (c.byteLength || 0), 0) || manifest.totalBytes || 0;
	const chunksTotal = manifest.chunks.length;
	const isGzipPerChunk = manifest.chunkedCodec === 'gzip-per-chunk';
	let loadedBytes = 0;
	let chunksDone = 0;

	let cache: Cache | null = null;
	if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
		try {
			cache = await caches.open(APP_BUNDLE_CACHE_NAME);
		} catch {
			cache = null;
		}
	}

	// Limit concurrent chunk fetches and inflations so we never hold all compressed
	// chunks and an extra contiguous rawBytes copy in RAM at once (~1 GB peak).
	const chunkBuffers = new Array<Uint8Array>(chunksTotal);
	let nextChunkIdx = 0;
	const fetchConcurrency = Math.min(8, chunksTotal);
	const fetchWorker = async (): Promise<void> => {
		while (true) {
			const idx = nextChunkIdx++;
			if (idx >= chunksTotal) return;
			const chunk = manifest.chunks[idx];
			const chunkVersion = chunk.sha256 ? chunk.sha256.slice(0, 16) : manifestVersion;
			const chunkUrl = chunkVersion
				? `${baseDir}${chunk.name}?v=${encodeURIComponent(chunkVersion)}`
				: `${baseDir}${chunk.name}`;
			const cacheKey = (() => {
				try {
					const base =
						typeof globalThis.location?.href === 'string'
							? globalThis.location.href
							: 'http://vibeos.invalid';
					return new URL(chunkUrl, base).href;
				} catch {
					return chunkUrl;
				}
			})();

			let res: Response | undefined;
			let fromCache = false;
			if (cache) {
				try {
					res = await cache.match(cacheKey);
					fromCache = Boolean(res && res.ok);
				} catch {
					res = undefined;
				}
			}
			let compressed: Uint8Array | null = null;
			if (res && res.ok) {
				const buf = new Uint8Array(await res.arrayBuffer());
				if (!fromCache || !chunk.byteLength || buf.byteLength === chunk.byteLength) {
					compressed = buf;
				} else if (cache) {
					try {
						void cache.delete(cacheKey).catch(() => {});
					} catch {
						// Ignore CacheStorage delete errors.
					}
				}
			}
			if (!compressed) {
				const fetched = await fetch(chunkUrl, fromCache ? { cache: 'reload', signal } : { signal });
				if (!fetched.ok) {
					throw new Error(`HTTP ${fetched.status} fetching snapshot chunk ${chunkUrl}`);
				}
				const buf = new Uint8Array(await fetched.arrayBuffer());
				if (chunk.byteLength && buf.byteLength !== chunk.byteLength) {
					throw new Error(
						`Snapshot chunk size mismatch for ${chunkUrl}: got ${buf.byteLength}, expected ${chunk.byteLength}`,
					);
				}
				if (cache) {
					try {
						void cache
							.put(cacheKey, new Response(buf, { headers: fetched.headers }))
							.catch(() => {});
					} catch {
						// Ignore CacheStorage quota or opaque-response errors.
					}
				}
				compressed = buf;
			}
			loadedBytes += compressed.byteLength;
			chunksDone++;
			onProgress?.({ loadedBytes, totalBytes, chunksDone, chunksTotal, phase: 'downloading' });
			if (isGzipPerChunk) {
				const out = await new Response(
					new Blob([compressed as BlobPart])
						.stream()
						.pipeThrough(
							new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
						),
				).arrayBuffer();
				chunkBuffers[idx] = new Uint8Array(out);
			} else {
				chunkBuffers[idx] = compressed;
			}
		}
	};
	await Promise.all(Array.from({ length: fetchConcurrency }, () => fetchWorker()));

	onProgress?.({ loadedBytes, totalBytes, chunksDone, chunksTotal, phase: 'decompressing' });
	let decoded: HleSnapshot;
	if (manifest.codec === 'gzip' && !isGzipPerChunk) {
		let streamIdx = 0;
		const chunkStream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (streamIdx >= chunkBuffers.length) {
					controller.close();
					return;
				}
				const buf = chunkBuffers[streamIdx];
				// Release each compressed chunk as soon as DecompressionStream pulls it.
				chunkBuffers[streamIdx] = new Uint8Array(0);
				streamIdx++;
				controller.enqueue(buf);
			},
		});
		const decompressed = await new Response(
			chunkStream.pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>),
		).arrayBuffer();
		chunkBuffers.length = 0;
		await new Promise((r) => setTimeout(r, 0));
		decoded = decodeHleSnapshot(new Uint8Array(decompressed));
	} else {
		await new Promise((r) => setTimeout(r, 0));
		decoded = decodeHleSnapshotFromChunks(chunkBuffers);
		chunkBuffers.length = 0;
	}

	return decoded;
}

export function openBundledWin32App(
	api: DesktopAPI,
	spec: BundledWin32AppSpec,
	extraArgs: readonly string[] = [],
): DesktopWindow {
	const resolvedCompatProfile = spec.compatProfile ?? getActiveWin32CompatOverride();
	const sessionShutdown = activeWin32SessionShutdown;
	const exeBasename = basenameOf(spec.exeName);
	const defaultDirName = exeBasename.replace(/\.exe$/i, '') || 'app';
	const mountCwd = spec.cwd ?? `C:\\${defaultDirName}`;
	const previewCandidates = [spec.id, exeBasename, spec.title];
	const initialPreview = lookupCachedAppPreview(previewCandidates);
	const windowMeta = resolvePreviewWindowMeta(initialPreview, {
		title: spec.title,
		width: spec.width ?? 660,
		height: spec.height ?? 470,
		minWidth: spec.minWidth ?? 320,
		minHeight: spec.minHeight ?? 240,
	});

	const iconEra = resolveWin32IconEra(resolvedCompatProfile);
	let currentIcon = iconUrl(
		spec.icon ?? getWindowsEraIcon(iconEra, inferWindowsEraIconRoleForExe(exeBasename)),
	);

	return resolveWin32HostApi(api).openWindow({
		title: windowMeta.title,
		appId: spec.id,
		icon: currentIcon,
		width: windowMeta.width,
		height: windowMeta.height,
		minWidth: windowMeta.minWidth,
		minHeight: windowMeta.minHeight,
		resizable: true,
		render: (win: DesktopWindow) => {
			const isPureGameCanvas =
				spec.id === 'game-doom-win32' || exeBasename.toLowerCase() === 'doom.exe';
			const surfaceBg = isPureGameCanvas ? '#000000' : win32SurfaceBgForProfile(resolvedCompatProfile);
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-runner';
			if (isPureGameCanvas) {
				root.dataset.win32PureCanvas = 'true';
			}
			root.style.position = 'relative';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.overflow = 'hidden';
			root.style.background = surfaceBg;
			root.style.border = '0';
			root.style.padding = '0';
			root.style.margin = '0';
			root.style.color = '#000000';
			root.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
			root.style.fontSize = '12px';

			const stage = document.createElement('div');
			stage.style.flex = '1';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.position = 'relative';
			stage.style.overflow = 'hidden';
			stage.style.display = 'block';
			stage.style.background = surfaceBg;
			stage.style.border = '0';
			stage.style.padding = '0';
			stage.style.margin = '0';

			const previewLayer = createWin32LaunchPreviewLayer({
				win,
				profile: resolvedCompatProfile,
				preview: initialPreview,
				lookupCandidates: previewCandidates,
				fallbackTitle: windowMeta.title,
			});

			const showBootStatus = Boolean(
				spec.manifestUrl ||
					(spec.extraDirs && spec.extraDirs.length > 0) ||
					matchChunkedBundleUrl(spec.exeUrl),
			);
			const bootOverlay = showBootStatus ? document.createElement('div') : null;
			const bootStatusTextEl = showBootStatus ? document.createElement('div') : null;
			const bootDetailTextEl = showBootStatus ? document.createElement('div') : null;
			const bootProgressFillEl = showBootStatus ? document.createElement('div') : null;
			let bootOverlayDismissed = false;
			let lastBootLogAt = 0;

			const formatMb = (bytes: number): string => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
			const logBootMilestone = (msg: string, force = false): void => {
				const now = performance.now();
				if (!force && now - lastBootLogAt < 5000) return;
				lastBootLogAt = now;
				console.info('[win32] %s boot: %s', exeBasename, msg);
			};

			const setBootStatus = (
				phase: string,
				options?: { detail?: string; progress?: number | null; forceLog?: boolean },
			): void => {
				if (bootOverlayDismissed || !bootStatusTextEl || !bootDetailTextEl || !bootProgressFillEl) {
					return;
				}
				bootStatusTextEl.textContent = phase;
				bootDetailTextEl.textContent = options?.detail ?? '';
				if (typeof options?.progress === 'number' && Number.isFinite(options.progress)) {
					const pct = Math.max(0, Math.min(100, Math.round(options.progress * 100)));
					bootProgressFillEl.style.width = `${pct}%`;
					bootProgressFillEl.style.opacity = '1';
				} else {
					bootProgressFillEl.style.width = '100%';
					bootProgressFillEl.style.opacity = '0.45';
				}
				logBootMilestone(
					options?.detail ? `${phase} (${options.detail})` : phase,
					options?.forceLog === true,
				);
			};

			const dismissBootOverlay = (): void => {
				if (bootOverlayDismissed) return;
				bootOverlayDismissed = true;
				bootOverlay?.remove();
			};

			if (bootOverlay && bootStatusTextEl && bootDetailTextEl && bootProgressFillEl) {
				bootOverlay.className = 'vo-win32-boot-status';
				bootOverlay.dataset.appId = spec.id;
				bootOverlay.style.position = 'absolute';
				bootOverlay.style.inset = '0';
				// Must sit above .vo-w32-live (z-index: 20) so the generic white preview never covers boot progress.
				bootOverlay.style.zIndex = '30';
				bootOverlay.style.display = 'flex';
				bootOverlay.style.flexDirection = 'column';
				bootOverlay.style.alignItems = 'center';
				bootOverlay.style.justifyContent = 'center';
				bootOverlay.style.gap = '10px';
				bootOverlay.style.padding = '24px';
				bootOverlay.style.background = 'linear-gradient(180deg, #1b2230 0%, #111620 100%)';
				bootOverlay.style.color = '#e8edf7';
				bootOverlay.style.fontFamily = '"Segoe UI", "Tahoma", "Noto Sans", sans-serif';
				bootOverlay.style.fontSize = '13px';
				bootOverlay.style.pointerEvents = 'none';
				bootOverlay.style.textAlign = 'center';

				const iconEl = document.createElement('img');
				iconEl.src = currentIcon;
				iconEl.alt = '';
				iconEl.width = 48;
				iconEl.height = 48;
				iconEl.style.width = '48px';
				iconEl.style.height = '48px';
				iconEl.style.objectFit = 'contain';

				const headingEl = document.createElement('div');
				headingEl.textContent = spec.title;
				headingEl.style.fontSize = '18px';
				headingEl.style.fontWeight = '600';
				headingEl.style.letterSpacing = '0.01em';

				bootStatusTextEl.textContent = 'Preparing runtime...';
				bootStatusTextEl.style.fontSize = '13px';
				bootStatusTextEl.style.color = '#d2dcf0';

				const barTrack = document.createElement('div');
				barTrack.style.width = 'min(360px, 80%)';
				barTrack.style.height = '6px';
				barTrack.style.borderRadius = '999px';
				barTrack.style.background = 'rgba(255, 255, 255, 0.14)';
				barTrack.style.overflow = 'hidden';

				bootProgressFillEl.style.height = '100%';
				bootProgressFillEl.style.width = '4%';
				bootProgressFillEl.style.borderRadius = '999px';
				bootProgressFillEl.style.background = '#4c9aff';
				bootProgressFillEl.style.transition = 'width 120ms ease-out';
				barTrack.appendChild(bootProgressFillEl);

				bootDetailTextEl.textContent = '';
				bootDetailTextEl.style.fontSize = '11px';
				bootDetailTextEl.style.color = '#97a6c2';
				bootDetailTextEl.style.fontVariantNumeric = 'tabular-nums';

				bootOverlay.append(iconEl, headingEl, bootStatusTextEl, barTrack, bootDetailTextEl);
				root.append(stage, previewLayer.element, bootOverlay);
			} else {
				root.append(stage, previewLayer.element);
			}
			win.content.replaceChildren(root);

			const abortController = new AbortController();
			let disposed = false;
			const processHandle: LiveWin32ProcessHandle = registerLiveWin32Process({
				imageName: exeBasename,
				windowTitle: spec.title,
				workingSetBytes: (spec.memoryMb ?? 48) * 512 * 1024,
				terminate: () => win.close(),
			});
			let activeKernel: X86HleKernel | null = null;
			let activeWorkerSession: Win32SessionWorker | null = null;
			let activeWorkerNtKernel: NtKernel | null = null;
			let activeWv2Host: MountedWin32WebView2Host | null = null;
			let activeStudioViewportHost: MountedRobloxStudioViewportHost | null = null;
			const activeTestModeSessions = new Map<string, ActiveRobloxTestModeSession>();
			const stopAllTestModeSessions = (): void => {
				for (const session of [...activeTestModeSessions.values()]) {
					session.stop();
				}
				activeTestModeSessions.clear();
			};
			if (spec.id === 'roblox-studio') {
				activeStudioViewportHost = createRobloxStudioViewportHost(stage, {
					onError: (err) => {
						console.warn('[roblox-viewport-bridge] delta error:', err);
					},
				});
			}
			const unregisterTestModeLaunch =
				spec.id === 'roblox-studio'
					? onRobloxTestModeLaunch((event) => {
							if (disposed) return;
							const existing = activeTestModeSessions.get(event.instanceId);
							if (existing) existing.stop();
							const session = startRobloxTestModeSession(
								api,
								event,
								currentIcon,
								(id) => {
									activeTestModeSessions.delete(id);
								},
								activeWorkerNtKernel ?? activeKernel?.kernel ?? null,
							);
							activeTestModeSessions.set(event.instanceId, session);
						})
					: () => {};
			const unregisterActiveInstance = registerActiveWin32AppInstance({
				appId: spec.id,
				focus: () => win.focus(),
				deliverProtocolUri: (uri: string): boolean => {
					if (disposed) return false;
					if (spec.id === 'roblox-studio' && activeWorkerSession) {
						activeWorkerSession.post({
							type: 'win32-call',
							method: '__robloxAuthCallback',
							args: [uri],
						});
						return true;
					}
					if (!activeKernel) return false;
					if (spec.id === 'roblox-studio') {
						const res = deliverRobloxStudioAuthCallback(activeKernel, uri);
						if (!res.delivered) {
							console.warn('[win32] Roblox OAuth pipe delivery failed:', res);
						} else {
							console.info(
								'[win32] Roblox OAuth pipe write ok (pipe=%s buildId=%s bytes=%d)',
								res.pipeName,
								res.buildIdentifier,
								res.bytesWritten,
							);
						}
						return res.delivered;
					}
					return false;
				},
			});
			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				winTheme: winThemeForProfile(resolvedCompatProfile),
				osProfile: resolvedCompatProfile,
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						const clean = title.trim();
						win.setTitle(clean);
						processHandle.updateTitle(clean);
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(
						api,
						win,
						{ ...spec, icon: currentIcon },
						'win2k',
						snap,
						onUserClose,
						resolvedCompatProfile,
					);
				},
			});
			stage.addEventListener('pointerdown', (ev) => {
				const target = ev.target as HTMLElement | null;
				if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
					return;
				}
				renderer?.focusPrimaryWindow();
			});
			let isConsoleApp = false;
			let detachRenderer: (() => void) | null = null;
			let conhostView: MountedConhostView | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			const companionKernels: X86HleKernel[] = [];
			const companionStepLoops: X86HleStepLoopHandle[] = [];
			const companionHandles: LiveWin32ProcessHandle[] = [];
			const stderrChunks: string[] = [];

			let stopRuntime = (): void => {};
			const closeImmediately = (): void => {
				if (disposed) return;
				disposed = true;
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
				win.close();
			};

			const hostSync = createHostWindowSync(win, stage, () => renderer, {
				...spec,
				onAllWindowsClosed: closeImmediately,
			});

			stopRuntime = (): void => {
				dismissBootOverlay();
				const kernelToDispose = activeKernel;
				activeKernel = null;
				activeWorkerSession = null;
				activeWorkerNtKernel = null;
				unregisterTestModeLaunch();
				stopAllTestModeSessions();
				if (activeStudioViewportHost) {
					activeStudioViewportHost.dispose();
					activeStudioViewportHost = null;
				}
				if (activeWv2Host) {
					activeWv2Host.dispose();
					activeWv2Host = null;
				}
				unregisterActiveInstance();
				processHandle.unregister();
				hostSync.dispose();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				for (const loop of companionStepLoops) {
					loop.stop();
				}
				companionStepLoops.length = 0;
				for (const k of companionKernels) {
					k.dispose();
				}
				companionKernels.length = 0;
				if (kernelToDispose) {
					kernelToDispose.dispose();
				}
				for (const handle of companionHandles) {
					handle.unregister();
				}
				companionHandles.length = 0;
				if (conhostView) {
					conhostView.dispose();
					conhostView = null;
				}
				if (detachRenderer) {
					detachRenderer();
					detachRenderer = null;
				}
				if (renderer) {
					renderer.destroy();
					renderer = null;
				}
			};

			const showError = (heading: string, err: unknown): void => {
				if (disposed) return;
				dismissBootOverlay();
				previewLayer.dismiss();
				stopRuntime();
				const { summary, detail } = formatError(err);

				const errorPane = document.createElement('div');
				errorPane.style.flex = '1';
				errorPane.style.display = 'flex';
				errorPane.style.flexDirection = 'column';
				errorPane.style.padding = '16px';
				errorPane.style.gap = '8px';
				errorPane.style.overflow = 'auto';
				errorPane.style.background = '#d4d0c8';
				errorPane.style.color = '#000000';
				errorPane.style.userSelect = 'text';

				const titleEl = document.createElement('div');
				titleEl.style.fontWeight = '700';
				titleEl.style.color = '#800000';
				titleEl.textContent = heading;

				const targetEl = document.createElement('div');
				targetEl.style.fontSize = '11px';
				targetEl.style.color = '#404040';
				targetEl.textContent = `Asset URL: ${spec.exeUrl}`;

				const msgEl = document.createElement('pre');
				msgEl.style.margin = '0';
				msgEl.style.padding = '8px';
				msgEl.style.background = '#ffffff';
				msgEl.style.borderTop = '1px solid #808080';
				msgEl.style.borderLeft = '1px solid #808080';
				msgEl.style.borderRight = '1px solid #ffffff';
				msgEl.style.borderBottom = '1px solid #ffffff';
				msgEl.style.whiteSpace = 'pre-wrap';
				msgEl.style.wordBreak = 'break-word';
				msgEl.style.fontFamily = 'monospace';
				msgEl.style.fontSize = '11px';
				const lines = [summary];
				if (stderrChunks.length > 0) {
					lines.push('', 'stderr:', stderrChunks.join(''));
				}
				if (detail) {
					lines.push('', detail);
				}
				msgEl.textContent = lines.join('\n');

				errorPane.append(titleEl, targetEl, msgEl);
				root.replaceChildren(errorPane);
			};

			const fetchStaticAsset = async (
				url: string,
				onProgress?: (progress: ChunkedBundleProgress) => void,
			): Promise<Uint8Array> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				const chunkedBytes = await resolveChunkedBundleAsset(url, abortController.signal, onProgress);
				if (chunkedBytes) {
					return chunkedBytes;
				}
				const res = await fetch(url, { signal: abortController.signal });
				if (!res.ok) {
					throw new Error(`HTTP ${res.status} ${res.statusText || ''} fetching ${url}`.trim());
				}
				if (url.endsWith('.gz')) {
					if (!res.body) {
						throw new Error(`Empty response body while decompressing ${url}`);
					}
					const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
					return new Uint8Array(buf);
				}
				return new Uint8Array(await res.arrayBuffer());
			};

			interface ChunkedBundleManifest {
				chunkDir?: string;
				files: Array<{
					path: string;
					size: number;
					chunks: Array<{ hash: string; offset: number; size: number }>;
				}>;
			}

			const tryLoadChunkedBundle = async (
				manifestUrl: string,
				wantedNames: Set<string>,
				wantedDirPrefixes: readonly string[] = [],
			): Promise<Record<string, Uint8Array> | null> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				let res: Response;
				try {
					res = await fetch(manifestUrl, { signal: abortController.signal });
				} catch {
					return null;
				}
				if (!res.ok) return null;
				const contentType = res.headers.get('content-type') ?? '';
				if (contentType.includes('text/html')) return null;
				let manifest: ChunkedBundleManifest;
				try {
					manifest = (await res.json()) as ChunkedBundleManifest;
				} catch {
					return null;
				}
				if (!manifest || !Array.isArray(manifest.files)) return null;
				const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
				const chunkDir = (manifest.chunkDir ?? 'chunks').replace(/^\/+|\/+$/g, '');
				const chunkCache = new Map<string, Promise<Uint8Array>>();
				const fetchChunk = (hash: string): Promise<Uint8Array> => {
					let p = chunkCache.get(hash);
					if (!p) {
						p = fetchStaticAsset(`${baseDir}${chunkDir}/${hash}.bin`);
						chunkCache.set(hash, p);
					}
					return p;
				};
				const lowerDirPrefixes = wantedDirPrefixes.map((p) => {
					const clean = p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
					return clean ? `${clean}/` : '';
				}).filter(Boolean);
				const matched = manifest.files.filter((entry) => {
					const norm = entry.path.replace(/^\/+/, '');
					const lower = norm.toLowerCase();
					if (wantedNames.has(norm) || wantedNames.has(lower)) return true;
					return lowerDirPrefixes.some((pfx) => lower.startsWith(pfx));
				});
				const out: Record<string, Uint8Array> = {};
				const CONCURRENCY = 8;
				for (let i = 0; i < matched.length; i += CONCURRENCY) {
					const batch = matched.slice(i, i + CONCURRENCY);
					await Promise.all(
						batch.map(async (entry) => {
							const assembled = new Uint8Array(entry.size);
							const parts = await Promise.all(entry.chunks.map((c) => fetchChunk(c.hash)));
							for (let k = 0; k < entry.chunks.length; k++) {
								assembled.set(parts[k], entry.chunks[k].offset);
							}
							out[entry.path.replace(/^\/+/, '')] = assembled;
						}),
					);
				}
				return out;
			};

			const runWithConcurrency = async <T, R>(
				items: readonly T[],
				concurrency: number,
				worker: (item: T, index: number) => Promise<R>,
			): Promise<R[]> => {
				const results = new Array<R>(items.length);
				if (items.length === 0) return results;
				let nextIdx = 0;
				const workerCount = Math.min(Math.max(1, concurrency), items.length);
				const workers: Promise<void>[] = [];
				for (let w = 0; w < workerCount; w++) {
					workers.push(
						(async () => {
							while (nextIdx < items.length) {
								if (abortController.signal.aborted) {
									throw new DOMException('Aborted', 'AbortError');
								}
								const idx = nextIdx++;
								results[idx] = await worker(items[idx]!, idx);
							}
						})(),
					);
				}
				await Promise.all(workers);
				return results;
			};

			const expandExtraDirs = async (
				extraDirs: readonly BundledWin32AppExtraDir[],
				explicitNames: Set<string>,
				onFileFetched?: (bytes: number, filesDone: number, filesTotal: number) => void,
				onManifestListed?: (filesToFetch: number, cachedFiles: number) => void,
			): Promise<Array<readonly [string, Uint8Array]>> => {
				if (extraDirs.length === 0) return [];
				const results: Array<readonly [string, Uint8Array]> = [];
				const toFetch: Array<{ url: string; name: string }> = [];
				const seenLower = new Set<string>(explicitNames);

				for (const dir of extraDirs) {
					const urlWithSlash = dir.url.endsWith('/') ? dir.url : `${dir.url}/`;
					const matched = matchChunkedBundleUrl(`${urlWithSlash}_`);
					if (!matched) continue;
					const dirFilePrefix = matched.filePath.replace(/_$/, '').replace(/^\/+|\/+$/g, '');
					const dirFilePrefixLower = dirFilePrefix ? `${dirFilePrefix.toLowerCase()}/` : '';
					const namePrefix = dir.name.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
					const manifest = await defaultChunkedBundleResolver.getManifest(
						matched.bundleBaseUrl,
						abortController.signal,
					);
					let perManifest = extraDirListingCache.get(manifest);
					if (!perManifest) {
						perManifest = new Map();
						extraDirListingCache.set(manifest, perManifest);
					}
					const cacheKey = `${matched.bundleBaseUrl}\0${urlWithSlash}\0${dirFilePrefixLower}\0${namePrefix}`;
					let listing = perManifest.get(cacheKey);
					if (!listing) {
						const built: MemoizedExtraDirEntry[] = [];
						for (const entry of manifest.files) {
							const norm = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
							const normLower = norm.toLowerCase();
							if (dirFilePrefixLower && !normLower.startsWith(dirFilePrefixLower)) continue;
							const relInside = dirFilePrefixLower ? norm.slice(dirFilePrefixLower.length) : norm;
							if (!relInside) continue;
							const targetName = namePrefix ? `${namePrefix}/${relInside}` : relInside;
							built.push({
								url: `${urlWithSlash}${relInside}`,
								name: targetName,
								nameLower: targetName.toLowerCase(),
							});
						}
						listing = built;
						perManifest.set(cacheKey, listing);
					}
					for (const item of listing) {
						if (seenLower.has(item.nameLower)) continue;
						seenLower.add(item.nameLower);
						const cached = defaultChunkedBundleResolver.getCachedFile(item.url);
						if (cached) {
							results.push([item.name, cached]);
						} else {
							toFetch.push({ url: item.url, name: item.name });
						}
					}
				}

				onManifestListed?.(toFetch.length, results.length);

				let filesDone = 0;
				const filesTotal = toFetch.length;
				const fetched = await runWithConcurrency(toFetch, 24, async (item) => {
					const bytes = await fetchStaticAsset(item.url);
					filesDone++;
					onFileFetched?.(bytes.byteLength, filesDone, filesTotal);
					return [item.name, bytes] as const;
				});
				results.push(...fetched);
				return results;
			};

			const boot = async (): Promise<void> => {
				try {
					const launchArgs = [...(spec.args ?? []), ...extraArgs].filter((a) => a.length > 0);
					const exeWinPath = `${mountCwd.replace(/\\+$/, '')}\\${exeBasename}`;
					const commandLine =
						launchArgs.length > 0
							? [quoteWinArg(exeWinPath), ...launchArgs.map(quoteWinArg)].join(' ')
							: quoteWinArg(exeWinPath);

					const hasCliArgs = extraArgs.length > 0;
					const requestedPlaceId =
						spec.id === 'roblox-studio'
							? resolveRobloxStudioPlaceIdFromLaunch(extraArgs)
							: null;
					if (spec.id === 'roblox-studio' && (!hasCliArgs || requestedPlaceId !== null)) {
						setBootStatus(
							requestedPlaceId
								? `Resuming Roblox Studio place ${requestedPlaceId}...`
								: 'Resuming Roblox Studio menu...',
							{
								detail: requestedPlaceId ? 'Loading place snapshot...' : 'Loading menu snapshot...',
								progress: 0.05,
								forceLog: true,
							},
						);
						const runtimeExtras = (spec.extraFiles ?? []).filter(
							(e) => !/\.(dll|pack|exe)$/i.test(e.name),
						);
						const qmlDirs = (spec.extraDirs ?? []).filter((d) => /^qml$/i.test(d.name));
						const [ntKernelResult, snapshotResult, runtimeExtrasResult, qmlFilesResult] = await Promise.allSettled([
							getKernel().then((vibeKernel) =>
								initNtKernelForProfile(vibeKernel.fs, resolvedCompatProfile),
							),
							(async () => {
								if (requestedPlaceId) {
									const placeSnap = await fetchAndDecodeHleMenuSnapshot(
										getRobloxStudioPlaceSnapshotManifestUrl(requestedPlaceId),
										abortController.signal,
										(p) => {
											if (p.phase === 'downloading') {
												const frac = p.totalBytes > 0 ? p.loadedBytes / p.totalBytes : 0;
												setBootStatus(`Resuming Roblox Studio place ${requestedPlaceId}...`, {
													detail: `${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${p.chunksDone}/${p.chunksTotal} chunks)`,
													progress: 0.08 + frac * 0.78,
												});
											} else if (p.phase === 'decompressing') {
												setBootStatus(`Resuming Roblox Studio place ${requestedPlaceId}...`, {
													detail: 'Decompressing snapshot...',
													progress: 0.9,
													forceLog: true,
												});
											}
										},
									);
									if (placeSnap) return placeSnap;
								}
								const authSnap =
									(await fetchAndDecodeHleMenuSnapshot(
										ROBLOX_STUDIO_AUTH_SNAPSHOT_MANIFEST_URL,
										abortController.signal,
										(p) => {
											if (p.phase === 'downloading') {
												const frac = p.totalBytes > 0 ? p.loadedBytes / p.totalBytes : 0;
												setBootStatus('Resuming Roblox Studio...', {
													detail: `${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${p.chunksDone}/${p.chunksTotal} chunks)`,
													progress: 0.08 + frac * 0.78,
												});
											} else if (p.phase === 'decompressing') {
												setBootStatus('Resuming Roblox Studio...', {
													detail: 'Decompressing snapshot...',
													progress: 0.9,
													forceLog: true,
												});
											}
										},
									)) ??
									(await fetchAndDecodeHleMenuSnapshot(
										ROBLOX_STUDIO_AUTH_SNAPSHOT_FALLBACK_URL,
										abortController.signal,
										(p) => {
											if (p.phase === 'downloading') {
												const frac = p.totalBytes > 0 ? p.loadedBytes / p.totalBytes : 0;
												setBootStatus('Resuming Roblox Studio...', {
													detail: `${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${p.chunksDone}/${p.chunksTotal} chunks)`,
													progress: 0.08 + frac * 0.78,
												});
											} else if (p.phase === 'decompressing') {
												setBootStatus('Resuming Roblox Studio...', {
													detail: 'Decompressing snapshot...',
													progress: 0.9,
													forceLog: true,
												});
											}
										},
									));
								if (authSnap) return authSnap;
								return fetchAndDecodeHleMenuSnapshot(
									ROBLOX_STUDIO_MENU_SNAPSHOT_MANIFEST_URL,
									abortController.signal,
									(p) => {
										if (p.phase === 'downloading') {
											const frac = p.totalBytes > 0 ? p.loadedBytes / p.totalBytes : 0;
											setBootStatus('Resuming Roblox Studio menu...', {
												detail: `${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${p.chunksDone}/${p.chunksTotal} chunks)`,
												progress: 0.08 + frac * 0.78,
											});
										} else if (p.phase === 'decompressing') {
											setBootStatus('Resuming Roblox Studio menu...', {
												detail: 'Decompressing snapshot...',
												progress: 0.9,
												forceLog: true,
											});
										}
									},
								);
							})(),
							runWithConcurrency(runtimeExtras, 12, async (extra) => {
								const data = await fetchStaticAsset(extra.url);
								return [extra.name, data] as const;
							}),
							expandExtraDirs(qmlDirs, new Set<string>()),
						]);
						if (disposed || !renderer) return;
						if (snapshotResult.status === 'rejected' && isAbortError(snapshotResult.reason)) {
							return;
						}
						if (ntKernelResult.status === 'rejected' && isAbortError(ntKernelResult.reason)) {
							return;
						}
						if (runtimeExtrasResult.status === 'rejected' && !isAbortError(runtimeExtrasResult.reason)) {
							console.warn('[win32] failed to stage Roblox Studio runtime extras:', runtimeExtrasResult.reason);
						}
						if (qmlFilesResult.status === 'rejected' && !isAbortError(qmlFilesResult.reason)) {
							console.warn('[win32] failed to stage Roblox Studio Qml files:', qmlFilesResult.reason);
						}
						const runtimeFiles: Array<readonly [string, Uint8Array]> = [
							...(runtimeExtrasResult.status === 'fulfilled' ? runtimeExtrasResult.value : []),
							...(qmlFilesResult.status === 'fulfilled' ? qmlFilesResult.value : []),
						];
						if (
							ntKernelResult.status === 'fulfilled' &&
							snapshotResult.status === 'fulfilled' &&
							snapshotResult.value
						) {
							try {
								const ntKernel = ntKernelResult.value;
								const decodedSnapshot = snapshotResult.value;
								if (runtimeFiles.length > 0) {
									const cwdPosix = ntKernel.objectManager.windowsToPosix(mountCwd).replace(/\/+$/, '');
									const overlay =
										ntKernel.fs instanceof BundleOverlayFs
											? ntKernel.fs
											: new BundleOverlayFs(ntKernel.fs);
									if (ntKernel.fs !== overlay) {
										(ntKernel as { fs: typeof ntKernel.fs }).fs = overlay;
									}
									const pendingWrites: Array<{ path: string; data: Uint8Array }> = [];
									const dirsToCreate: string[] = [];
									const seenDirs = new Set<string>();
									const queueDir = (dirPath: string): void => {
										const parts = dirPath.split('/').filter(Boolean);
										let cur = '';
										for (const part of parts) {
											cur += `/${part}`;
											if (!seenDirs.has(cur)) {
												seenDirs.add(cur);
												dirsToCreate.push(cur);
											}
										}
									};
									queueDir(cwdPosix);
									for (const [relName, data] of runtimeFiles) {
										const posixPath = /^[A-Za-z]:[\\/]/.test(relName)
											? ntKernel.objectManager.windowsToPosix(relName)
											: `${cwdPosix}/${relName.replace(/\\/g, '/').replace(/^\/+/, '')}`;
										const slashIdx = posixPath.lastIndexOf('/');
										if (slashIdx > 0) queueDir(posixPath.slice(0, slashIdx));
										pendingWrites.push({ path: posixPath, data });
									}
									overlay.mountBatch(pendingWrites, dirsToCreate);
									const pluginDirs = (spec.extraDirs ?? []).filter((d) =>
										/^(builtinplugins|builtinstandaloneplugins|extracontent)$/i.test(d.name),
									);
									if (pluginDirs.length > 0) {
										void expandExtraDirs(pluginDirs, new Set<string>())
											.then((pluginFiles) => {
												if (disposed || pluginFiles.length === 0) return;
												const pluginWrites: Array<{ path: string; data: Uint8Array }> = [];
												const pluginDirPaths: string[] = [];
												const seenPluginDirs = new Set<string>();
												for (const [relName, data] of pluginFiles) {
													if (/\.d$/i.test(relName)) continue;
													const posixPath = `${cwdPosix}/${relName.replace(/\\/g, '/').replace(/^\/+/, '')}`;
													const slashIdx = posixPath.lastIndexOf('/');
													if (slashIdx > 0) {
														const parts = posixPath.slice(0, slashIdx).split('/').filter(Boolean);
														let cur = '';
														for (const part of parts) {
															cur += `/${part}`;
															if (!seenPluginDirs.has(cur)) {
																seenPluginDirs.add(cur);
																pluginDirPaths.push(cur);
															}
														}
													}
													pluginWrites.push({ path: posixPath, data });
												}
												if (pluginWrites.length > 0) {
													overlay.mountBatch(pluginWrites, pluginDirPaths);
												}
											})
											.catch((err) => {
												if (!isAbortError(err)) {
													console.warn('[win32] failed to stage Roblox Studio built-in plugins:', err);
												}
											});
									}
								}
								const tRestore0 = performance.now();

								let revealedOnce = false;
								const treeSink = createCoalescedTreeSink(
									(tree) => {
										if (disposed || !renderer) return;
										renderer.renderWindowTree(tree);
										activeWv2Host?.syncContainers();
										hostSync.onWindowTree(tree);
										if (tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
											dismissBootOverlay();
											previewLayer.dismiss();
										}
									},
									(tree) => {
										if (!revealedOnce && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
											revealedOnce = true;
											return true;
										}
										return false;
									},
								);

								// Ensure maxMemoryMb accommodates the snapshot's guest address space plus
								// headroom (for example auth-snapshot-v21-hle2 requires ~1187 MiB while
								// apps.ts defaults roblox-studio to maxMemoryMb: 1024).
								const snapshotRequiredMb = Math.ceil(
									(decodedSnapshot.header?.mem?.byteLength ?? 0) / (1024 * 1024),
								);
								const resolvedMaxMemoryMb = Math.max(
									spec.maxMemoryMb ?? 1024,
									snapshotRequiredMb > 0 ? Math.ceil(snapshotRequiredMb / 64) * 64 + 256 : 0,
								);

								if (win32SessionWorkersEnabled()) {
									const vibeFs = (await getKernel()).fs as unknown as NtFsLike;
									if (disposed || !renderer) return;
									activeWorkerNtKernel = ntKernel;
									const workerSession = startWin32WorkerSession({
										api,
										win,
										renderer,
										hostSync,
										ntKernel,
										vibeFs,
										compatProfile: resolvedCompatProfile,
										hiveProfile: resolvedCompatProfile,
										title: spec.title,
										exeName: exeBasename,
										files: {},
										commandLine,
										args: launchArgs,
										cwd: mountCwd,
										pid: processHandle.pid,
										hleSnapshot: decodedSnapshot,
										bootExeByteLength: 60 * 1024 * 1024,
										env: spec.env,
										memoryMb: spec.memoryMb ?? 256,
										maxMemoryMb: resolvedMaxMemoryMb,
										studioViewportHost: activeStudioViewportHost,
										isShellLauncherStub: false,
										stderrChunks,
										sessionShutdown,
										isDisposed: () => disposed,
										pushTree: (tree) => treeSink.push(tree),
										dismissPreview: () => {
											dismissBootOverlay();
											previewLayer.dismiss();
										},
										previewLayer,
										closeImmediately,
										showError,
										onBootProgress: (p) => {
											if (p.phase === 'pages' && p.total > 0) {
												setBootStatus('Resuming Roblox Studio menu...', {
													detail: `Restoring memory (${Math.round((p.done / p.total) * 100)}%)...`,
													progress: 0.9 + (p.done / p.total) * 0.08,
												});
											}
										},
										onWorkerLoaded: (info) => {
											if (disposed || !renderer) return;
											isConsoleApp = false;
											if (exeBasename.toLowerCase() === 'robloxstudiobeta.exe') {
												hostSync.syncHostSizeNow?.();
											}
											dismissBootOverlay();
											previewLayer.dismiss();
											renderer.focusPrimaryWindow();
											console.info(
												'[win32] %s resumed menu snapshot in worker after %.1f ms (kernel %.1f ms)',
												exeBasename,
												performance.now() - tRestore0,
												info.loadMs,
											);
										},
										onRobloxAuthResult: (res) => {
											if (!res.delivered) {
												console.warn('[win32] Roblox OAuth pipe delivery failed:', res);
											} else {
												console.info(
													'[win32] Roblox OAuth pipe write ok (pipe=%s buildId=%s bytes=%d)',
													res.pipeName,
													res.buildIdentifier,
													res.bytesWritten,
												);
											}
										},
										onRobloxTestModeLaunchEvent: (event) => {
											notifyRobloxTestModeLaunch(event);
										},
										onRobloxStudioLaunchPlace: (placeId) => {
											if (disposed || !/^\d+$/.test(placeId)) return;
											if (requestedPlaceId === placeId) return;
											closeImmediately();
											openBundledWin32App(api, spec, ['-placeId', placeId]);
										},
									});
									activeWorkerSession = workerSession.session;
									detachRenderer = workerSession.detachRenderer;
									stepLoopHandle = { stop: workerSession.stop, isRunning: () => true };
									return;
								}

								const bootConfig = getInteractiveBootConfig(60 * 1024 * 1024);
								const wv2Host = createWin32WebView2Host(stage, {}, { appId: spec.id });
								activeWv2Host = wv2Host;
								const hleKernel = await createMainThreadHleKernel({
									kernel: ntKernel,
									commandLine,
									pid: processHandle.pid,
									compatProfile: resolvedCompatProfile,
									jitTiering: bootConfig.jitTiering,
									systemProvider: win32SystemProvider,
									webView2HostAdapter: wv2Host.adapter,
									memoryMb: spec.memoryMb ?? 256,
									maxMemoryMb: resolvedMaxMemoryMb,
									...(spec.env ? { env: spec.env } : {}),
									netTransport: createFetchWinNetTransport((url, init) =>
										stompFetch(url, init as Parameters<typeof stompFetch>[1]),
									),
									callbacks: {
										onStderr: (text) => {
											if (stderrChunks.length < 64) stderrChunks.push(text);
										},
										onShutdown: (flags) => {
											if (!disposed) sessionShutdown?.(flags);
										},
										onWindowTreeUpdate: (tree) => {
											if (disposed || !renderer) return;
											treeSink.push(tree);
										},
										onFramebufferUpdate: (hwnd, width, height, rgba) => {
											if (disposed || !renderer) return;
											renderer.updateFramebuffer(hwnd, width, height, rgba);
											if (previewLayer.shouldDismissOnFramebuffer(hwnd, width, height, rgba)) {
												dismissBootOverlay();
												previewLayer.dismiss();
											}
										},
										onMessageBox: (event) => {
											if (!disposed) {
												dismissBootOverlay();
												previewLayer.dismiss();
												openWin32MessageBox(api, event, win);
											}
											return 1;
										},
										onOpenHelp: ({ helpFile, command }) => {
											if (!disposed) {
												openWin32HtmlHelp(api, helpFile, command);
											}
										},
										onFileDialog: (req) => {
											if (disposed) return Promise.resolve(null);
											return handleWin32FileDialog(ntKernel, req, activeStudioViewportHost);
										},
										onFontDialog: (req) => {
											if (disposed) return Promise.resolve(null);
											return openWin32FontDialog(api, req, win, resolvedCompatProfile);
										},
										onColorDialog: (req) => {
											if (disposed) return Promise.resolve(null);
											return openWin32ColorDialog(api, req, win, resolvedCompatProfile);
										},
										onShellExecute: (req) => {
											if (disposed) return false;
											return handleWin32ShellExecute(api, req, resolvedCompatProfile, abortController.signal);
										},
										onRunFileDialog: (req) => {
											if (disposed) return Promise.resolve(null);
											return openWin32RunDialog(api, ntKernel, req, win, resolvedCompatProfile);
										},
										onBrowseFolder: (req) => {
											if (disposed) return Promise.resolve(null);
											return handleWin32BrowseFolder(ntKernel, req);
										},
										onAudioPcm: (packet) => {
											if (disposed || !renderer) return;
											renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
										},
										onExit: (exitCode, reason) => {
											if (disposed) return;
											if (exitCode === 0 && (hostSync.sawPrimaryWindow() || reason === 'post-quit')) {
												closeImmediately();
											}
										},
									},
								});

								if (disposed || !renderer) return;
								await restoreX86HleSnapshotAsync(hleKernel, decodedSnapshot, {
									queueActivation: true,
									emitCallbacks: false,
									budgetMs: 8,
									signal: abortController.signal,
									onProgress: (p) => {
										if (p.phase === 'pages' && p.total > 0) {
											setBootStatus('Resuming Roblox Studio menu...', {
												detail: `Restoring memory (${Math.round((p.done / p.total) * 100)}%)...`,
												progress: 0.9 + (p.done / p.total) * 0.08,
											});
										}
									},
								});
								if (disposed || !renderer) return;
								if (exeBasename.toLowerCase() === 'robloxstudiobeta.exe') {
									enableStudioDefaultDockLayoutFlags(hleKernel.mem);
									enableStudioLocalCoreScriptsFlag(hleKernel.mem);
									void bindStudioAotModules({
										indexUrl: ROBLOX_STUDIO_AOT_INDEX_URL,
										loadedModules: hleKernel.win32.loadedModules,
										mem: hleKernel.mem,
										attachModule: (mod) => hleKernel.cpu.attachAotModule(mod),
									})
										.then((res) => {
											if (res.indexLoaded && res.modulesLoaded > 0) {
												console.info(
													'[vibestudio-aot] loaded %d modules (%d blocks): %s',
													res.modulesLoaded,
													res.blocksCount,
													res.matchedNames.join(', '),
												);
											}
										})
										.catch(() => {});
								}
								activeKernel = hleKernel;
								isConsoleApp = false;
								detachRenderer = renderer.attachToKernel(hleKernel);
								hostSync.attachKernel(hleKernel);
								const restoredTree = hleKernel.getWindowTreeSnapshot();
								hostSync.onWindowTree(restoredTree);
								if (exeBasename.toLowerCase() === 'robloxstudiobeta.exe') {
									hostSync.syncHostSizeNow?.();
								}
								dismissBootOverlay();
								previewLayer.dismiss();
								renderer.focusPrimaryWindow();
								console.info(
									'[win32] %s resumed menu snapshot in %.1f ms (windows=%d)',
									exeBasename,
									performance.now() - tRestore0,
									restoredTree.windows.length,
								);

								stepLoopHandle = hleKernel.stepLoop({
									maxInstructionsPerFrame: bootConfig.maxInstructionsPerFrame,
									maxWallMs: bootConfig.maxWallMs,
									bootMaxInstructionsPerFrame: bootConfig.bootMaxInstructionsPerFrame,
									bootMaxWallMs: bootConfig.bootMaxWallMs,
									frameIntervalMs: bootConfig.frameIntervalMs,
									onExit: (result: X86HleRunResult) => {
										if (disposed) return;
										if (result.exitCode === 0 && hostSync.sawPrimaryWindow()) {
											closeImmediately();
											return;
										}
										if (result.exitCode !== 0 || !hostSync.sawPrimaryWindow()) {
											const extra = result.stderr.trim() || result.stdout.trim();
											const msg = extra
												? `${exeBasename} exited with code ${result.exitCode}\n\n${extra}`
												: `${exeBasename} exited with code ${result.exitCode} after ${result.instructions} instructions.`;
											showError(`${spec.title} exited`, new Error(msg));
										}
									},
									onError: (err: unknown) => {
										if (disposed || isAbortError(err)) return;
										showError(`Win32 runtime error in ${exeBasename}`, err);
									},
								});
								return;
							} catch (snapErr) {
								if (disposed || isAbortError(snapErr)) return;
								console.warn(
									'[win32] %s menu snapshot restore failed, falling back to cold boot:',
									exeBasename,
									snapErr,
								);
								if (activeWv2Host) {
									activeWv2Host.dispose();
									activeWv2Host = null;
								}
								activeKernel = null;
							}
						} else if (snapshotResult.status === 'rejected') {
							console.warn(
								'[win32] %s menu snapshot fetch failed, falling back to cold boot:',
								exeBasename,
								snapshotResult.reason,
							);
						}
					}

					const extraList = spec.extraFiles ?? [];
					const companionList = spec.companionExes ?? [];
					const extraDirList = spec.extraDirs ?? [];
					setBootStatus('Loading bundle manifest...', { progress: 0.02, forceLog: true });
					void ensureAppPreviewCatalogWarmed();
					void getPeStubRegistry().catch(() => null);
					void defaultAotWasmLoader.prefetchAotModulesParallel([
						spec.id,
						exeBasename,
						...extraList.map((e) => basenameOf(e.name)),
						...companionList.map((e) => basenameOf(e.name)),
					]);

					const wantedNames = new Set<string>([
						exeBasename,
						exeBasename.toLowerCase(),
						...extraList.flatMap((e) => [e.name, e.name.toLowerCase()]),
						...companionList.flatMap((e) => [e.name, e.name.toLowerCase()]),
					]);
					const chunkedFiles =
						spec.manifestUrl && !matchChunkedBundleUrl(spec.exeUrl)
							? await tryLoadChunkedBundle(
									spec.manifestUrl,
									wantedNames,
									extraDirList.map((d) => d.name),
								)
							: null;

					const extraNamesLower = new Set<string>(extraList.map((e) => e.name.toLowerCase()));
					const uniqueCompanions = companionList.filter(
						(c) =>
							c.name.toLowerCase() !== exeBasename.toLowerCase() &&
							!extraNamesLower.has(c.name.toLowerCase()),
					);
					let totalFilesPlanned = 1 + extraList.length + uniqueCompanions.length;
					let filesCompleted = 0;
					let bytesCompleted = 0;
					let lastUiUpdateAt = 0;
					const reportDownloadProgress = (force = false): void => {
						const now = performance.now();
						if (!force && now - lastUiUpdateAt < 80) return;
						lastUiUpdateAt = now;
						const frac = totalFilesPlanned > 0 ? filesCompleted / totalFilesPlanned : 0;
						setBootStatus(`Downloading ${spec.title} assets...`, {
							detail: `${filesCompleted}/${totalFilesPlanned} files · ${formatMb(bytesCompleted)} downloaded`,
							progress: Math.max(0.03, Math.min(0.92, 0.03 + frac * 0.89)),
							forceLog: force,
						});
					};

					const explicitNamesLower = new Set<string>([
						...extraNamesLower,
						...companionList.map((c) => c.name.toLowerCase()),
					]);
					const [[ntKernel, catalogExeBytes], extraEntries, companionEntries, extraDirEntries] = await Promise.all([
						getKernel().then((vibeKernel) =>
							Promise.all([
								initNtKernelForProfile(vibeKernel.fs, resolvedCompatProfile),
								tryLoadCatalogBinaryForProfile(
									vibeKernel.fs,
									resolvedCompatProfile,
									exeBasename,
									abortController.signal,
								),
							]),
						),
						runWithConcurrency(extraList, 12, async (extra) => {
							const fromChunked = chunkedFiles?.[extra.name];
							const data = fromChunked ?? (await fetchStaticAsset(extra.url));
							filesCompleted++;
							bytesCompleted += data.byteLength;
							reportDownloadProgress();
							return [extra.name, data] as const;
						}),
						runWithConcurrency(uniqueCompanions, 12, async (companion) => {
							const fromChunked = chunkedFiles?.[companion.name];
							const data = fromChunked ?? (await fetchStaticAsset(companion.url));
							filesCompleted++;
							bytesCompleted += data.byteLength;
							reportDownloadProgress();
							return [companion.name, data] as const;
						}),
						chunkedFiles
							? Promise.resolve(
									Object.entries(chunkedFiles).filter(
										([k]) =>
											k.toLowerCase() !== exeBasename.toLowerCase() &&
											!explicitNamesLower.has(k.toLowerCase()),
									),
								)
							: expandExtraDirs(
									extraDirList,
									explicitNamesLower,
									(bytes) => {
										filesCompleted++;
										bytesCompleted += bytes;
										reportDownloadProgress();
									},
									(filesToFetch, cachedFiles) => {
										totalFilesPlanned = 1 + extraList.length + uniqueCompanions.length + filesToFetch + cachedFiles;
										filesCompleted += cachedFiles;
										reportDownloadProgress(true);
									},
								),
					]);
					if (disposed || !renderer) return;
					setBootStatus(`Loading ${exeBasename}...`, {
						detail: `${formatMb(bytesCompleted)} assets ready`,
						progress: 0.93,
						forceLog: true,
					});
					const exeBytes =
						catalogExeBytes ??
						chunkedFiles?.[exeBasename] ??
						(await fetchStaticAsset(spec.exeUrl, (p) => {
							const pct = p.totalBytes > 0 ? p.loadedBytes / p.totalBytes : 0;
							setBootStatus(`Downloading ${exeBasename}...`, {
								detail: `${formatMb(p.loadedBytes)} / ${formatMb(p.totalBytes)} (${p.chunksDone}/${p.chunksTotal} chunks)`,
								progress: 0.93 + pct * 0.05,
							});
						}));
					if (disposed || !renderer) return;
					filesCompleted++;
					bytesCompleted += exeBytes.byteLength;
					setBootStatus(`Initializing ${exeBasename}...`, {
						detail: `${filesCompleted} files (${formatMb(bytesCompleted)}) · mounting into x86 HRT runtime`,
						progress: 0.98,
						forceLog: true,
					});
					const extractedIcon = extractPePrimaryIconDataUrl(exeBytes, { size: 32 });
					if (extractedIcon) {
						currentIcon = extractedIcon;
						win.setIcon(extractedIcon);
					}

					const files: Record<string, Uint8Array> = { [exeBasename]: exeBytes };
					for (const [name, data] of extraEntries) {
						files[name] = data;
					}
					for (const [name, data] of companionEntries) {
						files[name] = data;
					}
					for (const [name, data] of extraDirEntries) {
						files[name] = data;
					}

					let revealedOnce = false;
					const treeSink = createCoalescedTreeSink(
						(tree) => {
							if (disposed || !renderer) return;
							renderer.renderWindowTree(tree);
							activeWv2Host?.syncContainers();
							hostSync.onWindowTree(tree);
							if (tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								dismissBootOverlay();
								previewLayer.dismiss();
							}
						},
						(tree) => {
							if (!revealedOnce && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								revealedOnce = true;
								return true;
							}
							return false;
						},
					);

					let delegatedToShell = false;
					const isShellLauncherStub = /^(control|write)\.exe$/i.test(exeBasename);
					const bootConfig = getInteractiveBootConfig(exeBytes.byteLength);

					const wv2Host = createWin32WebView2Host(stage, {}, { appId: spec.id });
					activeWv2Host = wv2Host;
					const hleKernel = await createMainThreadHleKernel({
						kernel: ntKernel,
						commandLine,
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						jitTiering: bootConfig.jitTiering,
						systemProvider: win32SystemProvider,
						webView2HostAdapter: wv2Host.adapter,
						memoryMb: spec.memoryMb ?? 48,
						maxMemoryMb: spec.maxMemoryMb ?? 128,
						...(spec.env ? { env: spec.env } : {}),
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								treeSink.push(tree);
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								renderer.updateFramebuffer(hwnd, width, height, rgba);
								if (previewLayer.shouldDismissOnFramebuffer(hwnd, width, height, rgba)) {
									dismissBootOverlay();
									previewLayer.dismiss();
								}
							},
							onMessageBox: (event) => {
								if (!disposed) {
									dismissBootOverlay();
									previewLayer.dismiss();
									openWin32MessageBox(api, event, win);
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									openWin32HtmlHelp(api, helpFile, command);
								}
							},
							onFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32FileDialog(ntKernel, req, activeStudioViewportHost);
							},
							onFontDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32FontDialog(api, req, win, resolvedCompatProfile);
							},
							onColorDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32ColorDialog(api, req, win, resolvedCompatProfile);
							},
							onShellExecute: (req) => {
								if (disposed) return false;
								const ok = handleWin32ShellExecute(api, req, resolvedCompatProfile, abortController.signal);
								if (ok) {
									delegatedToShell = true;
									if (isShellLauncherStub && !hostSync.sawPrimaryWindow()) {
										// Launcher stubs like control.exe set a 10s WM_TIMER before exiting with code 1.
										// Close the stub window immediately once delegation succeeds.
										queueMicrotask(() => closeImmediately());
									}
								}
								return ok;
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32RunDialog(api, ntKernel, req, win, resolvedCompatProfile);
							},
							onBrowseFolder: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32BrowseFolder(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
							onExit: (exitCode, reason) => {
								if (disposed) return;
								if (
									isConsoleApp ||
									(delegatedToShell && !hostSync.sawPrimaryWindow()) ||
									(exitCode === 0 && (hostSync.sawPrimaryWindow() || reason === 'post-quit'))
								) {
									closeImmediately();
								}
							},
						},
					});

					activeKernel = hleKernel;

					for (const companion of companionList) {
						const companionBasename = basenameOf(companion.name);
						const companionWinPath = `${mountCwd.replace(/\\+$/, '')}\\${companionBasename}`;
						const companionHandle = registerLiveWin32Process({
							imageName: companionBasename,
							windowTitle: `${spec.title} (${companionBasename})`,
							workingSetBytes: (spec.memoryMb ?? 48) * 512 * 1024,
							terminate: () => win.close(),
						});
						companionHandles.push(companionHandle);
						const companionKernel = await createMainThreadHleKernel({
							kernel: ntKernel,
							commandLine: quoteWinArg(companionWinPath),
							pid: companionHandle.pid,
							compatProfile: resolvedCompatProfile,
							jitTiering: bootConfig.jitTiering,
							systemProvider: win32SystemProvider,
							memoryMb: spec.memoryMb ?? 48,
							maxMemoryMb: spec.maxMemoryMb ?? 128,
							...(spec.env ? { env: spec.env } : {}),
							callbacks: {
								onStderr: (text) => {
									if (stderrChunks.length < 64) stderrChunks.push(text);
								},
							},
						});
						companionKernels.push(companionKernel);
						await companionKernel.loadBundle({
							exeName: companionBasename,
							files,
							cwd: mountCwd,
						});
						if (disposed || !renderer) return;
						const companionLoop = companionKernel.stepLoop({
							maxInstructionsPerFrame: bootConfig.maxInstructionsPerFrame,
							maxWallMs: bootConfig.maxWallMs,
							bootMaxInstructionsPerFrame: bootConfig.bootMaxInstructionsPerFrame,
							bootMaxWallMs: bootConfig.bootMaxWallMs,
							frameIntervalMs: bootConfig.frameIntervalMs,
							onExit: (result: X86HleRunResult) => {
								if (disposed) return;
								if (result.exitCode !== 0) {
									console.warn(
										'[win32] companion %s exited with code %d after %d instructions',
										companionBasename,
										result.exitCode,
										result.instructions,
									);
								}
							},
							onError: (err: unknown) => {
								if (disposed || isAbortError(err)) return;
								console.warn('[win32] companion %s runtime error:', companionBasename, err);
							},
						});
						companionStepLoops.push(companionLoop);
					}

					await hleKernel.loadBundle({
						exeName: exeBasename,
						files,
						args: launchArgs.length > 0 ? launchArgs : undefined,
						cwd: mountCwd,
					});
					if (disposed || !renderer) return;
					if (exeBasename.toLowerCase() === 'robloxstudiobeta.exe') {
						enableStudioDefaultDockLayoutFlags(hleKernel.mem);
						enableStudioLocalCoreScriptsFlag(hleKernel.mem);
					}
					setBootStatus(`Starting ${exeBasename}...`, {
						detail: 'Executing guest entry point',
						progress: null,
						forceLog: true,
					});

					isConsoleApp = hleKernel.loadedImage?.info.subsystem === 3 && !spec.preferGui;
					let bundledConhostView: MountedConhostView | null = null;
					const promoteBundledToGui = (tree?: ReturnType<X86HleKernel['getWindowTreeSnapshot']>): void => {
						if (!isConsoleApp || !renderer || !hleKernel) return;
						isConsoleApp = false;
						if (bundledConhostView) {
							bundledConhostView.dispose();
							bundledConhostView = null;
						}
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						const snap = tree ?? hleKernel.getWindowTreeSnapshot();
						renderer.renderWindowTree(snap);
						hostSync.onWindowTree(snap);
						renderer.focusPrimaryWindow();
					};
					if (isConsoleApp) {
						const resolvedConsoleStyle: 'classic' | 'win11-terminal' =
							spec.consoleStyle ??
							(win.content.closest('.kd-profile-win11') ? 'win11-terminal' : 'classic');
						bundledConhostView = mountWin32ConhostView({
							hostEl: stage,
							win,
							hleKernel,
							style: resolvedConsoleStyle,
							initialTitle: spec.title,
							onTitleChange: (title) => processHandle.updateTitle(title),
						});
						previewLayer.dismiss();
						detachRenderer = () => {
							bundledConhostView?.dispose();
							bundledConhostView = null;
						};
						const prevOnTree = hleKernel.win32.callbacks.onWindowTreeUpdate;
						hleKernel.win32.callbacks.onWindowTreeUpdate = (tree) => {
							if (isConsoleApp && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								promoteBundledToGui(tree);
								return;
							}
							prevOnTree?.(tree);
						};
					} else {
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
						renderer.focusPrimaryWindow();
					}

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: bootConfig.maxInstructionsPerFrame,
						maxWallMs: bootConfig.maxWallMs,
						bootMaxInstructionsPerFrame: bootConfig.bootMaxInstructionsPerFrame,
						bootMaxWallMs: bootConfig.bootMaxWallMs,
						frameIntervalMs: bootConfig.frameIntervalMs,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (
								isConsoleApp ||
								(delegatedToShell && !hostSync.sawPrimaryWindow()) ||
								(result.exitCode === 0 && hostSync.sawPrimaryWindow())
							) {
								closeImmediately();
								return;
							}
							// Windows says nothing when a program exits 0 without opening a window
							// (twunk_32.exe with no arguments, setup stubs, single-instance handoffs);
							// the console keeps the instruction count for anyone chasing an early bail.
							if (result.exitCode === 0 && !result.stderr.trim()) {
								console.info('[win32] %s exited 0 without a window after %d instructions', exeBasename, result.instructions);
								closeImmediately();
								return;
							}
							if (result.exitCode !== 0 || !hostSync.sawPrimaryWindow()) {
								const extra = result.stderr.trim() || result.stdout.trim();
								const msg = extra
									? `${exeBasename} exited with code ${result.exitCode}\n\n${extra}`
									: `${exeBasename} exited with code ${result.exitCode} after ${result.instructions} instructions.`;
								showError(`${spec.title} exited`, new Error(msg));
							}
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							showError(`Win32 runtime error in ${exeBasename}`, err);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					showError(`Failed to launch ${spec.title}`, err);
				}
			};

			void boot();

			return () => {
				disposed = true;
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

export function openSupermiumWin32App(
	api: DesktopAPI,
	extraArgs: readonly string[] = [],
): DesktopWindow {
	const resolvedCompatProfile = getActiveWin32CompatOverride();
	const sessionShutdown = activeWin32SessionShutdown;
	const spec: BundledWin32AppSpec = {
		id: 'winxp-supermium',
		title: 'Supermium',
		exeUrl: SUPERMIUM_ASSETS[0].url,
		exeName: 'chrome.exe',
		cwd: SUPERMIUM_MOUNT_DIR,
		width: 1024,
		height: 680,
		minWidth: 480,
		minHeight: 360,
		memoryMb: 64,
		maxMemoryMb: 512,
	};

	const currentIcon = getWindowsEraIcon(resolveWin32IconEra(resolvedCompatProfile), 'browser');
	return resolveWin32HostApi(api).openWindow({
		title: spec.title,
		appId: spec.id,
		icon: currentIcon,
		width: spec.width ?? 1024,
		height: spec.height ?? 680,
		minWidth: spec.minWidth ?? 480,
		minHeight: spec.minHeight ?? 360,
		resizable: true,
		render: (win: DesktopWindow) => {
			const surfaceBg = win32SurfaceBgForProfile(resolvedCompatProfile);
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-runner';
			root.style.position = 'relative';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.overflow = 'hidden';
			root.style.background = surfaceBg;

			const stage = document.createElement('div');
			stage.style.position = 'absolute';
			stage.style.inset = '0';
			stage.style.overflow = 'hidden';

			const previewLayer = createWin32LaunchPreviewLayer({
				win,
				profile: resolvedCompatProfile,
				preview: null,
				lookupCandidates: [],
				fallbackTitle: spec.title,
			});

			root.append(stage, previewLayer.element);
			win.content.replaceChildren(root);

			const abortController = new AbortController();
			const profiler = new SupermiumProfiler();
			let disposed = false;

			const processHandle: LiveWin32ProcessHandle = registerLiveWin32Process({
				imageName: 'chrome.exe',
				windowTitle: spec.title,
				workingSetBytes: 64 * 1024 * 1024,
				terminate: () => win.close(),
			});

			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				winTheme: winThemeForProfile(resolvedCompatProfile),
				osProfile: resolvedCompatProfile,
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						const clean = title.trim();
						win.setTitle(clean);
						processHandle.updateTitle(clean);
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(
						api,
						win,
						{ ...spec, icon: currentIcon },
						'win2k',
						snap,
						onUserClose,
						resolvedCompatProfile,
					);
				},
			});

			const hostSync = createHostWindowSync(win, stage, () => renderer, spec);
			let detachRenderer: (() => void) | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;

			const stopRuntime = (): void => {
				profiler.detach();
				processHandle.unregister();
				hostSync.dispose();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (detachRenderer) {
					detachRenderer();
					detachRenderer = null;
				}
				if (renderer) {
					renderer.destroy();
					renderer = null;
				}
			};

			const fetchAssetBytes = async (url: string): Promise<Uint8Array> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				try {
					const direct = await fetch(url, { signal: abortController.signal });
					if (direct.ok) {
						return new Uint8Array(await direct.arrayBuffer());
					}
				} catch (err) {
					if (isAbortError(err)) throw err;
					// Fall back to Stomp proxy when pages.eli.gift has no CORS headers.
				}
				const proxied = await stompFetch(url, { signal: abortController.signal });
				if (!proxied.ok) {
					throw new Error(`HTTP ${proxied.status} fetching ${url}`);
				}
				return new Uint8Array(await proxied.arrayBuffer());
			};

			const showFailure = (msg: string): void => {
				previewLayer.dismiss();
				const errEl = document.createElement('div');
				errEl.style.position = 'absolute';
				errEl.style.inset = '0';
				errEl.style.display = 'flex';
				errEl.style.alignItems = 'center';
				errEl.style.justifyContent = 'center';
				errEl.style.padding = '16px';
				errEl.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
				errEl.style.fontSize = '12px';
				errEl.style.color = '#8b0000';
				errEl.style.background = surfaceBg;
				errEl.style.whiteSpace = 'pre-wrap';
				errEl.textContent = msg;
				root.replaceChildren(errEl);
			};

			const boot = async (): Promise<void> => {
				try {
					profiler.setPhase('fetching');
					const tFetch0 = performance.now();
					const eagerAssets = SUPERMIUM_ASSETS.filter((a) => a.eager);
					void getPeStubRegistry().catch(() => null);
					void defaultAotWasmLoader.prefetchAotModulesParallel([
						'chrome.exe',
						...eagerAssets
							.filter((a) => /\.(exe|dll)$/i.test(a.relPath))
							.map((a) => basenameOf(a.relPath)),
					]);
					const [fetchedEntries, ntKernel] = await Promise.all([
						Promise.all(
							eagerAssets.map(async (asset) => [asset.relPath, await fetchAssetBytes(asset.url)] as const),
						),
						getKernel().then((vibeKernel) =>
							initNtKernelForProfile(vibeKernel.fs, resolvedCompatProfile),
						),
					]);
					if (disposed || !renderer) return;
					profiler.recordFetchMs(performance.now() - tFetch0);

					const files: Record<string, Uint8Array> = {};
					const versionPrefix = `${SUPERMIUM_VERSION}/`;
					for (const [relPath, bytes] of fetchedEntries) {
						files[relPath] = bytes;
						// Chromium DIR_ASSETS looks beside chrome.exe (C:\Supermium\icudtl.dat, *.pak, locales\)
						if (relPath.startsWith(versionPrefix)) {
							const stripped = relPath.slice(versionPrefix.length);
							files[stripped] = bytes;
							if (stripped.startsWith('Locales/')) {
								files[`locales/${stripped.slice('Locales/'.length)}`] = bytes;
							}
						}
					}

					const { args, commandLine } = buildSupermiumCommandLine(extraArgs);
					const supermiumDllCache = new Map<string, Uint8Array>();

					const wv2Host = createWin32WebView2Host(stage);
					const hleKernel = await createMainThreadHleKernel({
						kernel: ntKernel,
						commandLine,
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						systemProvider: win32SystemProvider,
						webView2HostAdapter: wv2Host.adapter,
						memoryMb: spec.memoryMb ?? 64,
						maxMemoryMb: spec.maxMemoryMb ?? 512,
						resolveDllBytes: async (dllName: string) => {
							const base = dllName.replace(/.*[/\\]/, '').toLowerCase();
							const cached = supermiumDllCache.get(base);
							if (cached) return cached;
							const match = SUPERMIUM_ASSETS.find(
								(a) => a.relPath.replace(/.*[/\\]/, '').toLowerCase() === base,
							);
							if (!match) return null;
							const bytes = await fetchAssetBytes(match.url);
							supermiumDllCache.set(base, bytes);
							return bytes;
						},
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								renderer.renderWindowTree(tree);
								hostSync.onWindowTree(tree);
								if (tree.windows.some((w) => w.visible)) {
									previewLayer.dismiss();
								}
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								renderer.updateFramebuffer(hwnd, width, height, rgba);
								if (previewLayer.shouldDismissOnFramebuffer(hwnd, width, height, rgba)) {
									previewLayer.dismiss();
								}
							},
							onMessageBox: (event) => {
								if (!disposed) {
									openWin32MessageBox(api, event, win);
								}
								return 1;
							},
							onShellExecute: (req) => {
								if (disposed) return false;
								return handleWin32ShellExecute(api, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
						},
					});

					await hleKernel.loadBundle({
						exeName: 'chrome.exe',
						files,
						args,
						cwd: SUPERMIUM_MOUNT_DIR,
					});
					if (disposed || !renderer) return;

					detachRenderer = renderer.attachToKernel(hleKernel);
					hostSync.attachKernel(hleKernel);
					hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
					renderer.focusPrimaryWindow();

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 4_000_000,
						maxWallMs: 14,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							const detail = result.stderr.trim() || result.stdout.trim();
							const reason = detail
								? `Supermium exited (code ${result.exitCode}): ${detail}`
								: `Supermium exited (code ${result.exitCode}, EIP 0x${(hleKernel.cpu.eip >>> 0).toString(16)})`;
							profiler.setPhase('halted', reason);
							console.debug('[Supermium]', formatSupermiumProfileText(profiler.snapshot(8)));
							showFailure(reason);
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							const { summary } = formatError(err);
							profiler.setPhase('error', summary);
							console.debug('[Supermium]', formatSupermiumProfileText(profiler.snapshot(8)));
							showFailure(summary);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					const { summary } = formatError(err);
					profiler.setPhase('error', summary);
					showFailure(summary);
				}
			};

			void boot();

			return () => {
				disposed = true;
				root.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

function createDwmButtonGlyph(kind: 'min' | 'max' | 'close'): SVGSVGElement {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('viewBox', '0 0 10 10');
	svg.setAttribute('width', '10');
	svg.setAttribute('height', '10');
	svg.setAttribute('class', 'w32-dwm-btn-glyph');
	svg.setAttribute('aria-hidden', 'true');
	if (kind === 'min') {
		const line = document.createElementNS(ns, 'line');
		line.setAttribute('x1', '1');
		line.setAttribute('y1', '8');
		line.setAttribute('x2', '9');
		line.setAttribute('y2', '8');
		line.setAttribute('stroke', 'currentColor');
		line.setAttribute('stroke-width', '1.4');
		svg.appendChild(line);
	} else if (kind === 'max') {
		const rect = document.createElementNS(ns, 'rect');
		rect.setAttribute('x', '1.5');
		rect.setAttribute('y', '1.5');
		rect.setAttribute('width', '7');
		rect.setAttribute('height', '7');
		rect.setAttribute('fill', 'none');
		rect.setAttribute('stroke', 'currentColor');
		rect.setAttribute('stroke-width', '1.3');
		svg.appendChild(rect);
	} else {
		const l1 = document.createElementNS(ns, 'line');
		l1.setAttribute('x1', '2');
		l1.setAttribute('y1', '2');
		l1.setAttribute('x2', '8');
		l1.setAttribute('y2', '8');
		l1.setAttribute('stroke', 'currentColor');
		l1.setAttribute('stroke-width', '1.4');
		const l2 = document.createElementNS(ns, 'line');
		l2.setAttribute('x1', '8');
		l2.setAttribute('y1', '2');
		l2.setAttribute('x2', '2');
		l2.setAttribute('y2', '8');
		l2.setAttribute('stroke', 'currentColor');
		l2.setAttribute('stroke-width', '1.4');
		svg.append(l1, l2);
	}
	return svg;
}

export function openWin32ExeFromVmDisk(
	api: DesktopAPI,
	mount: MountedVmDisk,
	relPath: string,
	extraArgs: readonly string[] = [],
): DesktopWindow {
	const vmEra = inferWindowsEraForVmMount(mount);
	const resolvedCompatProfile = getActiveWin32CompatOverride() ?? inferWin32CompatProfileForVmMount(mount);
	const sessionShutdown = activeWin32SessionShutdown;
	const normRel = normalizeVmRelPath(relPath);
	const exeName = basenameOf(normRel) || 'program.exe';
	const parentSlash = normRel.lastIndexOf('/');
	const parentRel = parentSlash > 0 ? normRel.slice(0, parentSlash) : '/';
	const cwdWin = vmMountPathToWinPath(mount.vmId, parentRel);
	const appId = `vm-exe-${mount.vmId}-${exeName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
	if (exeName.toLowerCase() === 'command.com') {
		return openProfileWin32App(api, 'cmd', resolvedCompatProfile ?? 'win2k', extraArgs, {
			title: 'MS-DOS Prompt (COMMAND.COM)',
			icon: getWindowsEraIcon(vmEra, 'terminal'),
			id: appId,
		});
	}
	const initialIconInfo = resolveInitialVmExeIcon(mount, normRel);
	let currentIcon = iconUrl(initialIconInfo.icon);
	let hasExtractedPeIcon = initialIconInfo.isRealPeIcon;
	const previewCandidates = [exeName];
	const initialPreview = lookupCachedAppPreview(previewCandidates);
	const windowMeta = resolvePreviewWindowMeta(initialPreview, {
		title: exeName,
		width: 640,
		height: 460,
		minWidth: 220,
		minHeight: 160,
	});

	return resolveWin32HostApi(api).openWindow({
		title: windowMeta.title,
		appId,
		icon: currentIcon,
		width: windowMeta.width,
		height: windowMeta.height,
		minWidth: windowMeta.minWidth,
		minHeight: windowMeta.minHeight,
		resizable: true,
		frameless: true,
		render: (win: DesktopWindow) => {
			win.element.classList.add('vo-window-win32-seamless');

			const dwmWin = document.createElement('div');
			dwmWin.className = 'w32-dwm-win';
			dwmWin.dataset.dwmStyle = mount.dwmStyle;
			dwmWin.dataset.active = 'true';
			dwmWin.dataset.maximized = 'false';
			dwmWin.style.position = 'relative';
			dwmWin.style.width = '100%';
			dwmWin.style.height = '100%';

			const glassSheet = document.createElement('div');
			glassSheet.className = 'w32-dwm-glass-sheet';

			const titlebar = document.createElement('div');
			titlebar.className = 'w32-dwm-titlebar';

			const dwmIcon = document.createElement('img');
			dwmIcon.className = 'w32-dwm-icon';
			dwmIcon.src = currentIcon;
			dwmIcon.alt = '';
			dwmIcon.draggable = false;

			const dwmTitle = document.createElement('span');
			dwmTitle.className = 'w32-dwm-title';
			dwmTitle.textContent = windowMeta.title;

			const controls = document.createElement('div');
			controls.className = 'w32-dwm-controls';

			const makeCaptionBtn = (
				kind: 'min' | 'max' | 'close',
				label: string,
				onClick: () => void,
			): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = `w32-dwm-btn w32-dwm-btn-${kind}`;
				btn.title = label;
				btn.setAttribute('aria-label', label);
				btn.appendChild(createDwmButtonGlyph(kind));
				btn.addEventListener('pointerdown', (ev) => {
					ev.stopPropagation();
				});
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					onClick();
				});
				return btn;
			};

			controls.append(
				makeCaptionBtn('min', 'Minimize', () => win.minimize()),
				makeCaptionBtn('max', 'Maximize', () => win.toggleMaximize()),
				makeCaptionBtn('close', 'Close', () => win.close()),
			);
			titlebar.append(dwmIcon, dwmTitle, controls);

			const unbindTitlebar = win.bindTitlebar(titlebar);
			const unsubState = win.onStateChange?.(({ focused, maximized }) => {
				dwmWin.dataset.active = String(focused);
				dwmWin.dataset.maximized = String(maximized);
			});

			const clientWrap = document.createElement('div');
			clientWrap.className = 'w32-dwm-client';
			clientWrap.style.display = 'flex';
			clientWrap.style.flexDirection = 'column';
			clientWrap.style.position = 'relative';

			const stage = document.createElement('div');
			stage.style.flex = '1';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.position = 'relative';
			stage.style.overflow = 'hidden';
			stage.style.display = 'block';

			const previewLayer = createWin32LaunchPreviewLayer({
				win,
				profile: resolvedCompatProfile,
				preview: initialPreview,
				lookupCandidates: previewCandidates,
				fallbackTitle: windowMeta.title,
				onLateTitle: (title) => {
					dwmTitle.textContent = title;
				},
			});

			clientWrap.append(stage, previewLayer.element);
			dwmWin.append(glassSheet, titlebar, clientWrap);
			win.content.replaceChildren(dwmWin);

			const abortController = new AbortController();
			let disposed = false;
			const processHandle: LiveWin32ProcessHandle = registerLiveWin32Process({
				imageName: exeName,
				windowTitle: exeName,
				workingSetBytes: 8 * 1024 * 1024,
				terminate: () => win.close(),
			});

			const setWindowTitle = (nextTitle: string): void => {
				const clean = nextTitle.trim();
				if (!clean || disposed) return;
				dwmTitle.textContent = clean;
				win.setTitle(clean);
				processHandle.updateTitle(clean);
			};

			const applyWindowIcon = (nextIcon: string): void => {
				if (!nextIcon || disposed) return;
				const resolved = iconUrl(nextIcon);
				currentIcon = resolved;
				dwmIcon.src = resolved;
				win.setIcon(resolved);
			};

			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				winTheme: mount.winTheme,
				osProfile: resolvedCompatProfile,
				embedded: true,
				autoInjectStyles: true,
				enableAudio: true,
				onTitleChange: (title) => {
					if (!disposed && isCleanWin32Title(title)) {
						setWindowTitle(title);
					}
				},
				createSecondaryWindowHost: (snap, onUserClose) => {
					if (disposed) return null;
					return createSecondaryDesktopWindowHost(
						api,
						win,
						{ id: appId, icon: currentIcon },
						'win2k',
						snap,
						onUserClose,
						resolvedCompatProfile,
					);
				},
			});

			stage.addEventListener('pointerdown', (ev) => {
				const target = ev.target as HTMLElement | null;
				if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
					return;
				}
				renderer?.focusPrimaryWindow();
			});

			let detachRenderer: (() => void) | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			const stderrChunks: string[] = [];

			let stopRuntime = (): void => {};
			const closeImmediately = (): void => {
				if (disposed) return;
				disposed = true;
				dwmWin.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				stopRuntime();
				win.close();
			};

			const hostSync = createHostWindowSync(win, stage, () => renderer, {
				minWidth: 220,
				minHeight: 160,
				onAllWindowsClosed: closeImmediately,
			});

			stopRuntime = (): void => {
				processHandle.unregister();
				hostSync.dispose();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (detachRenderer) {
					detachRenderer();
					detachRenderer = null;
				}
				if (renderer) {
					renderer.destroy();
					renderer = null;
				}
			};

			const showError = (heading: string, err: unknown): void => {
				if (disposed) return;
				previewLayer.dismiss();
				stopRuntime();
				const { summary, detail } = formatError(err);

				const errorPane = document.createElement('div');
				errorPane.style.flex = '1';
				errorPane.style.display = 'flex';
				errorPane.style.flexDirection = 'column';
				errorPane.style.padding = '16px';
				errorPane.style.gap = '8px';
				errorPane.style.overflow = 'auto';
				errorPane.style.background = '#d4d0c8';
				errorPane.style.color = '#000000';
				errorPane.style.userSelect = 'text';

				const titleEl = document.createElement('div');
				titleEl.style.fontWeight = '700';
				titleEl.style.color = '#800000';
				titleEl.textContent = heading;

				const targetEl = document.createElement('div');
				targetEl.style.fontSize = '11px';
				targetEl.style.color = '#404040';
				targetEl.textContent = `VM disk path: ${vmMountPathToWinPath(mount.vmId, normRel)} (${mount.displayLabel})`;

				const msgEl = document.createElement('pre');
				msgEl.style.margin = '0';
				msgEl.style.padding = '8px';
				msgEl.style.background = '#ffffff';
				msgEl.style.border = '1px solid #808080';
				msgEl.style.whiteSpace = 'pre-wrap';
				msgEl.style.wordBreak = 'break-word';
				msgEl.style.fontFamily = 'monospace';
				msgEl.style.fontSize = '11px';
				const lines = [summary];
				if (stderrChunks.length > 0) lines.push('', 'stderr:', stderrChunks.join(''));
				if (detail) lines.push('', detail);
				msgEl.textContent = lines.join('\n');

				errorPane.append(titleEl, targetEl, msgEl);
				stage.replaceChildren(errorPane);
			};

			const boot = async (): Promise<void> => {
				try {
					void ensureAppPreviewCatalogWarmed();
					void getPeStubRegistry().catch(() => null);
					void defaultAotWasmLoader.prefetchAotModulesParallel([exeName]);
					if (!hasExtractedPeIcon) {
						void lookupVmPeStubAsync(mount, normRel)
							.then((stub) => {
								if (stub?.iconDataUrl && !disposed && !hasExtractedPeIcon) {
									hasExtractedPeIcon = true;
									setCachedVmExeIcon(mount.vmId, normRel, stub.iconDataUrl);
									applyWindowIcon(stub.iconDataUrl);
								}
							})
							.catch(() => null);
					}
					const [exeBytes, vibeKernel, siblingEntries] = await Promise.all([
						mount.readFile(normRel),
						getKernel(),
						mount.listDir(parentRel).catch(() => []),
					]);
					if (disposed || !renderer) return;

					// Launching WIN.COM from a mounted VM disk boots that OS's instant vibeDOS desktop.
					// Standalone 16-bit Win16 NE executables run natively via Win16NeRunner + Win32HtmlRenderer.
					const vmBinKind = detectPortableBinaryKind(exeBytes, exeName);
					const iconDataUrl = extractPePrimaryIconDataUrl(exeBytes, { size: 32 });
					if (iconDataUrl && !disposed) {
						hasExtractedPeIcon = true;
						setCachedVmExeIcon(mount.vmId, normRel, iconDataUrl);
						applyWindowIcon(iconDataUrl);
					} else if (!disposed) {
						if (vmBinKind === 'pe' && !hasExtractedPeIcon) {
							setCachedVmExeIcon(mount.vmId, normRel, null);
						} else if (
							(vmBinKind === 'mz' || vmBinKind === 'com') &&
							!hasExtractedPeIcon &&
							initialIconInfo.role === 'executable'
						) {
							applyWindowIcon(getWindowsEraIcon(vmEra, 'terminal'));
						}
					}
					if (exeName.toLowerCase() === 'win.com') {
						const targetVm = mount.vmId || 'vibedos-win31';
						win.close();
						api.openEmulator(targetVm);
						return;
					}
					if (vmBinKind === 'ne') {
						if (disposed || !renderer) return;
						const activeRenderer = renderer;
						// each Win16 program runs its message loop and painting on its own worker
						const win16Process = await startWin16Process(
							exeBytes,
							{ exeName, commandLine: '' },
							(msg) => {
								if (disposed) return;
								if (msg.type === 'window-tree') {
									const primary = selectPrimaryWin32Window(msg.tree.windows);
									if (primary && isCleanWin32Title(primary.text)) {
										const clean = primary.text.trim();
										win.setTitle(clean);
										dwmTitle.textContent = clean;
									}
									activeRenderer.handleWorkerMessage(msg);
									if (msg.tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
										previewLayer.dismiss();
									}
									return;
								}
								activeRenderer.handleWorkerMessage(msg);
								if (msg.type === 'framebuffer') {
									previewLayer.dismiss();
								}
							},
						);
						if (disposed) {
							win16Process.stop();
							return;
						}
						activeRenderer.setHostMessageHandler((msg) => {
							if (disposed) return;
							win16Process.post(msg);
						});
						const origStop = stopRuntime;
						stopRuntime = () => {
							win16Process.stop();
							origStop();
						};
						return;
					}
					// Route 16-bit MS-DOS MZ/COM binaries (e.g. DOSREP.EXE, COMMAND.COM) through the
					// in-process DOS HRT loader (accelerated by vibe-hot.wasm) instead of failing in the PE loader.
					if (vmBinKind === 'mz' || vmBinKind === 'com') {
						void ensureVibeHotLoaded();
						const { VibeDosMachine, MemoryDosFs } = await loadLegacyDosMachine();
						if (disposed) return;
						const dosFs = new MemoryDosFs();
						dosFs.writeFile(exeName, exeBytes);
						const vm = new VibeDosMachine({ memoryMb: 16 });
						vm.mountDrive('C', dosFs);
						const loaded = vm.runProgram(`C:\\${exeName}`, '');
						if (!loaded.ok) {
							throw new Error(`DOS loader failed for ${exeName} (DOS error ${loaded.errorCode})`);
						}
						const dosWrap = document.createElement('div');
						dosWrap.style.width = '100%';
						dosWrap.style.height = '100%';
						dosWrap.style.display = 'flex';
						dosWrap.style.flexDirection = 'column';
						dosWrap.style.background = '#000000';

						const canvas = document.createElement('canvas');
						canvas.width = 720;
						canvas.height = 400;
						canvas.tabIndex = 0;
						canvas.style.flex = '1';
						canvas.style.minHeight = '0';
						canvas.style.width = '100%';
						canvas.style.height = '100%';
						canvas.style.objectFit = 'contain';
						canvas.style.imageRendering = 'pixelated';
						canvas.style.background = '#000000';
						canvas.style.outline = 'none';
						canvas.style.display = 'block';
						dosWrap.appendChild(canvas);
						stage.replaceChildren(dosWrap);
						canvas.focus();
						const ctx = canvas.getContext('2d');
						const onKeyDown = (ev: KeyboardEvent): void => {
							const mapped = domKeyToBiosKey(ev);
							if (!mapped) return;
							ev.preventDefault();
							ev.stopPropagation();
							vm.injectKey(mapped[0], mapped[1]);
						};
						const onPointerDown = (): void => {
							canvas.focus();
						};
						canvas.addEventListener('keydown', onKeyDown);
						canvas.addEventListener('pointerdown', onPointerDown);
						let dosRaf: number | null = null;
						let exitBarShown = false;
						let pooledImg: ImageData | null = null;
						let needsFullBlit = true;
						let lastBlinkMs = 0;
						const tickDos = (): void => {
							if (disposed) return;
							const stepRes = vm.stepFrame(40_000);
							if (document.hidden) {
								needsFullBlit = true;
							} else if (ctx) {
								const now = performance.now();
								const isTextMode = !vm.svga.isEnabled() && vm.vga.isTextMode();
								const textBlinkDue = isTextMode && now - lastBlinkMs >= 250;
								const screen = vm.getScreenSize();
								if (screen.width > 0 && screen.height > 0) {
									if (canvas.width !== screen.width || canvas.height !== screen.height) {
										canvas.width = screen.width;
										canvas.height = screen.height;
										pooledImg = ctx.createImageData(screen.width, screen.height);
										needsFullBlit = true;
									} else if (!pooledImg || pooledImg.width !== screen.width || pooledImg.height !== screen.height) {
										pooledImg = ctx.createImageData(screen.width, screen.height);
										needsFullBlit = true;
									}
									const rendered = vm.renderDirtyFrame(pooledImg.data, needsFullBlit, textBlinkDue);
									if (rendered) {
										const { frame, dirtyY0, dirtyY1 } = rendered;
										if (frame.width !== pooledImg.width || frame.height !== pooledImg.height) {
											canvas.width = frame.width;
											canvas.height = frame.height;
											pooledImg = ctx.createImageData(frame.width, frame.height);
											pooledImg.data.set(frame.rgba);
											ctx.putImageData(pooledImg, 0, 0);
										} else {
											if (frame.rgba !== pooledImg.data) pooledImg.data.set(frame.rgba);
											const y0 = needsFullBlit ? 0 : Math.max(0, Math.min(frame.height, dirtyY0));
											const y1 = needsFullBlit ? frame.height : Math.max(y0, Math.min(frame.height, dirtyY1));
											if (y1 > y0) {
												ctx.putImageData(pooledImg, 0, 0, 0, y0, frame.width, y1 - y0);
											}
										}
										needsFullBlit = false;
										lastBlinkMs = now;
										previewLayer.dismiss();
									} else if (textBlinkDue) {
										lastBlinkMs = now;
									}
								}
							}
							if (stepRes.terminated) {
								previewLayer.dismiss();
								if (!exitBarShown) {
									exitBarShown = true;
									const exitBar = document.createElement('div');
									exitBar.style.flexShrink = '0';
									exitBar.style.padding = '3px 8px';
									exitBar.style.background = '#1a1a1a';
									exitBar.style.color = '#c0c0c0';
									exitBar.style.borderTop = '1px solid #404040';
									exitBar.style.fontFamily = '"Consolas", "Lucida Console", monospace';
									exitBar.style.fontSize = '11px';
									exitBar.textContent = `[Program exited with code ${stepRes.exitCode}]`;
									dosWrap.appendChild(exitBar);
									setWindowTitle(`Finished - ${windowMeta.title}`);
								}
								return;
							}
							dosRaf = requestAnimationFrame(tickDos);
						};
						const origStop = stopRuntime;
						stopRuntime = () => {
							if (dosRaf !== null) {
								cancelAnimationFrame(dosRaf);
								dosRaf = null;
							}
							canvas.removeEventListener('keydown', onKeyDown);
							canvas.removeEventListener('pointerdown', onPointerDown);
							origStop();
						};
						dosRaf = requestAnimationFrame(tickDos);
						return;
					}

					const vmFs = createVmMountedNtFs(vibeKernel.fs, mount);
					const ntKernel = new NtKernel(vmFs);
					const files: Record<string, Uint8Array> = {
						[exeName.toLowerCase()]: exeBytes,
					};
					const dllCandidates = siblingEntries
						.filter(
							(e) =>
								!e.directory &&
								/\.dll$/i.test(e.name) &&
								e.size > 0 &&
								e.size <= 16 * 1024 * 1024 &&
								!HLE_OVERRIDE_DLLS.has(e.name.toLowerCase()),
						)
						.slice(0, 12);
					if (dllCandidates.length > 0) {
						void defaultAotWasmLoader.prefetchAotModulesParallel(dllCandidates.map((e) => e.name));
					}

					// Run NT kernel init and companion DLL reads in parallel.
					await Promise.all([
						ntKernel.init(),
						Promise.all(
							dllCandidates.map(async (entry) => {
								try {
									files[entry.name.toLowerCase()] = await mount.readFile(entry.relPath);
								} catch {
									// Ignore unreadable companion DLL.
								}
							}),
						),
					]);
					if (disposed || !renderer) return;

					const launchArgs = extraArgs.filter((a) => a.length > 0);
					const commandLine =
						launchArgs.length > 0
							? [exeName, ...launchArgs.map(quoteWinArg)].join(' ')
							: exeName;

					let revealedOnce = false;
					const treeSink = createCoalescedTreeSink(
						(tree) => {
							if (disposed || !renderer) return;
							renderer.renderWindowTree(tree);
							hostSync.onWindowTree(tree);
							if (tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								previewLayer.dismiss();
							}
						},
						(tree) => {
							if (!revealedOnce && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								revealedOnce = true;
								return true;
							}
							return false;
						},
					);

					let delegatedToShell = false;
					const isShellLauncherStub = /^(control|write)\.exe$/i.test(exeName);

					const wv2Host = createWin32WebView2Host(stage);
					const hleKernel = await createMainThreadHleKernel({
						kernel: ntKernel,
						commandLine,
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						systemProvider: win32SystemProvider,
						webView2HostAdapter: wv2Host.adapter,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								treeSink.push(tree);
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								renderer.updateFramebuffer(hwnd, width, height, rgba);
								if (previewLayer.shouldDismissOnFramebuffer(hwnd, width, height, rgba)) {
									previewLayer.dismiss();
								}
							},
							onMessageBox: (event) => {
								if (!disposed) {
									previewLayer.dismiss();
									openWin32MessageBox(api, event, win);
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									openWin32HtmlHelp(api, helpFile, command);
								}
							},
							onFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32FileDialog(ntKernel, req);
							},
							onFontDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32FontDialog(api, req, win, resolvedCompatProfile);
							},
							onColorDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32ColorDialog(api, req, win, resolvedCompatProfile);
							},
							onShellExecute: (req) => {
								if (disposed) return false;
								const ok = handleWin32ShellExecute(api, req, resolvedCompatProfile, abortController.signal);
								if (ok) {
									delegatedToShell = true;
									if (isShellLauncherStub && !hostSync.sawPrimaryWindow()) {
										queueMicrotask(() => closeImmediately());
									}
								}
								return ok;
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32RunDialog(api, ntKernel, req, win, resolvedCompatProfile);
							},
							onBrowseFolder: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32BrowseFolder(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
							onExit: (exitCode, reason) => {
								if (disposed) return;
								if (exitCode === 0 && (hostSync.sawPrimaryWindow() || reason === 'post-quit')) {
									closeImmediately();
								}
							},
						},
					});

					await hleKernel.loadBundle({
						exeName,
						files,
						args: launchArgs.length > 0 ? [...launchArgs] : undefined,
						cwd: cwdWin,
					});
					if (disposed || !renderer) return;

					detachRenderer = renderer.attachToKernel(hleKernel);
					hostSync.attachKernel(hleKernel);
					hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
					renderer.focusPrimaryWindow();

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 4_000_000,
						maxWallMs: 12,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (result.exitCode === 0 && hostSync.sawPrimaryWindow()) {
								closeImmediately();
								return;
							}
							if (result.exitCode !== 0 || !hostSync.sawPrimaryWindow()) {
								const extra = result.stderr.trim() || result.stdout.trim();
								const msg = extra
									? `${exeName} exited with code ${result.exitCode}\n\n${extra}`
									: `${exeName} exited with code ${result.exitCode} after ${result.instructions} instructions.`;
								showError(`${exeName} exited`, new Error(msg));
							}
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							showError(`Win32 runtime error in ${exeName}`, err);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					showError(`Failed to launch ${exeName}`, err);
				}
			};

			void boot();

			return () => {
				disposed = true;
				dwmWin.style.display = 'none';
				win.element.style.display = 'none';
				abortController.abort();
				unbindTitlebar();
				unsubState?.();
				stopRuntime();
			};
		},
	});
}

interface InSessionDesktopApiOptions {
	bottomInsetPx?: number;
}

interface InSessionDesktopHandle {
	api: DesktopAPI;
	closeAll: () => void;
	bringToFront: (el: HTMLElement) => void;
}

function getEraChromePalette(era: WindowsIconEra): {
	fontFamily: string;
	fontSize: string;
	border: string;
	frameBg: string;
	frameShadow: string;
	borderRadius: string;
	titleBgActive: string;
	titleColorActive: string;
	titleBgInactive: string;
	titleColorInactive: string;
	titleHeight: number;
	isWin31: boolean;
	isClassic: boolean;
	isModern: boolean;
} {
	switch (era) {
		case 'win31':
			return {
				fontFamily: '"MS Sans Serif", "Tahoma", Arial, sans-serif',
				fontSize: '11px',
				border: '1px solid #000000',
				frameBg: '#c0c0c0',
				frameShadow:
					'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080, inset 2px 2px 0 #dfdfdf, inset -2px -2px 0 #808080, 2px 2px 0 rgba(0,0,0,0.35)',
				borderRadius: '0',
				titleBgActive: '#000080',
				titleColorActive: '#ffffff',
				titleBgInactive: '#ffffff',
				titleColorInactive: '#000000',
				titleHeight: 20,
				isWin31: true,
				isClassic: true,
				isModern: false,
			};
		case 'win95':
		case 'winnt4':
			return {
				fontFamily: '"MS Sans Serif", "Tahoma", Arial, sans-serif',
				fontSize: '11px',
				border: '1px solid #000000',
				frameBg: '#c0c0c0',
				frameShadow: 'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080, 2px 2px 4px rgba(0,0,0,0.35)',
				borderRadius: '0',
				titleBgActive: '#000080',
				titleColorActive: '#ffffff',
				titleBgInactive: '#808080',
				titleColorInactive: '#c0c0c0',
				titleHeight: 20,
				isWin31: false,
				isClassic: true,
				isModern: false,
			};
		case 'win98':
		case 'winme':
		case 'win2k':
			return {
				fontFamily: '"MS Sans Serif", "Tahoma", Arial, sans-serif',
				fontSize: '11px',
				border: '1px solid #404040',
				frameBg: era === 'win98' ? '#c0c0c0' : '#d4d0c8',
				frameShadow: 'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080, 2px 2px 5px rgba(0,0,0,0.35)',
				borderRadius: '0',
				titleBgActive:
					era === 'win98'
						? 'linear-gradient(to right, #000080, #1084d0)'
						: 'linear-gradient(to right, #0a246a, #a6caf0)',
				titleColorActive: '#ffffff',
				titleBgInactive: 'linear-gradient(to right, #808080, #b5b5b5)',
				titleColorInactive: '#d4d0c8',
				titleHeight: 20,
				isWin31: false,
				isClassic: true,
				isModern: false,
			};
		case 'winxp':
			return {
				fontFamily: '"Tahoma", "MS Sans Serif", sans-serif',
				fontSize: '11px',
				border: '2px solid #0054e3',
				frameBg: '#ece9d8',
				frameShadow: '0 4px 14px rgba(0,0,0,0.42)',
				borderRadius: '7px 7px 0 0',
				titleBgActive: 'linear-gradient(to bottom, #3b93ff 0%, #0058ee 18%, #0050e0 82%, #003cb8 100%)',
				titleColorActive: '#ffffff',
				titleBgInactive: 'linear-gradient(to bottom, #8eaee6 0%, #7697e0 100%)',
				titleColorInactive: '#e5eeff',
				titleHeight: 26,
				isWin31: false,
				isClassic: false,
				isModern: false,
			};
		case 'win7':
			return {
				fontFamily: '"Segoe UI", "Tahoma", sans-serif',
				fontSize: '12px',
				border: '1px solid rgba(25, 65, 110, 0.72)',
				frameBg: 'rgba(182, 214, 245, 0.78)',
				frameShadow: '0 8px 24px rgba(0,0,0,0.45), inset 0 1px 0 rgba(255,255,255,0.7)',
				borderRadius: '6px 6px 2px 2px',
				titleBgActive: 'linear-gradient(to bottom, rgba(220,238,255,0.85), rgba(162,204,242,0.75))',
				titleColorActive: '#000000',
				titleBgInactive: 'rgba(218, 232, 244, 0.65)',
				titleColorInactive: '#333333',
				titleHeight: 26,
				isWin31: false,
				isClassic: false,
				isModern: true,
			};
		case 'win81':
			return {
				fontFamily: '"Segoe UI", sans-serif',
				fontSize: '12px',
				border: '1px solid #1b82c4',
				frameBg: '#ffffff',
				frameShadow: '0 4px 16px rgba(0,0,0,0.32)',
				borderRadius: '0',
				titleBgActive: '#1b82c4',
				titleColorActive: '#ffffff',
				titleBgInactive: '#ebebeb',
				titleColorInactive: '#555555',
				titleHeight: 28,
				isWin31: false,
				isClassic: false,
				isModern: true,
			};
		case 'win10':
			return {
				fontFamily: '"Segoe UI", sans-serif',
				fontSize: '12px',
				border: '1px solid #0078d7',
				frameBg: '#ffffff',
				frameShadow: '0 6px 20px rgba(0,0,0,0.34)',
				borderRadius: '0',
				titleBgActive: '#ffffff',
				titleColorActive: '#000000',
				titleBgInactive: '#f5f5f5',
				titleColorInactive: '#666666',
				titleHeight: 29,
				isWin31: false,
				isClassic: false,
				isModern: true,
			};
		case 'win11':
		default:
			return {
				fontFamily: '"Segoe UI Variable", "Segoe UI", sans-serif',
				fontSize: '12px',
				border: '1px solid rgba(0,0,0,0.18)',
				frameBg: 'rgba(243, 243, 243, 0.96)',
				frameShadow: '0 10px 28px rgba(0,0,0,0.32)',
				borderRadius: '8px',
				titleBgActive: 'rgba(243, 243, 243, 0.96)',
				titleColorActive: '#111111',
				titleBgInactive: 'rgba(248, 248, 248, 0.92)',
				titleColorInactive: '#666666',
				titleHeight: 32,
				isWin31: false,
				isClassic: false,
				isModern: true,
			};
	}
}

function createClassicFloatingDragOutline(rect: {
	left: number;
	top: number;
	width: number;
	height: number;
}): HTMLDivElement | null {
	if (typeof document === 'undefined' || !document.body) return null;
	const outline = document.createElement('div');
	outline.className = 'w32-dwm-classic-drag-outline';
	outline.style.position = 'fixed';
	outline.style.left = `${Math.round(rect.left)}px`;
	outline.style.top = `${Math.round(rect.top)}px`;
	outline.style.width = `${Math.max(40, Math.round(rect.width))}px`;
	outline.style.height = `${Math.max(24, Math.round(rect.height))}px`;
	outline.style.zIndex = '2147483000';
	outline.style.pointerEvents = 'none';
	outline.style.boxSizing = 'border-box';
	outline.style.border = '3px dotted rgba(255, 255, 255, 0.95)';
	outline.style.outline = '1px solid rgba(0, 0, 0, 0.85)';
	outline.style.mixBlendMode = 'difference';
	document.body.appendChild(outline);
	return outline;
}

function createInSessionDesktopApi(
	outerApi: DesktopAPI,
	stage: HTMLElement,
	era: WindowsIconEra,
	options?: InSessionDesktopApiOptions,
): InSessionDesktopHandle {
	const bottomInsetPx = options?.bottomInsetPx ?? 0;
	const palette = getEraChromePalette(era);

	if (era === 'win31') {
		stage.classList.add('vo-win31-session');
		if (!stage.querySelector('style[data-win31-session-style]')) {
			const styleEl = document.createElement('style');
			styleEl.dataset.win31SessionStyle = '1';
			styleEl.textContent = [
				'.vo-win31-session .w32-dwm-titlebar, .vo-win31-session .w32-dwm-glass-sheet { display: none !important; }',
				'.vo-win31-session .w32-dwm-win { border: none !important; box-shadow: none !important; background: transparent !important; border-radius: 0 !important; }',
				'.vo-win31-session .w32-dwm-client { border: none !important; }',
			].join('\n');
			stage.appendChild(styleEl);
		}
	}

	let zCounter = 120;
	let cascadeIndex = 0;

	interface ManagedWinEntry {
		el: HTMLElement;
		setFocused: (focused: boolean) => void;
		close: () => void;
	}
	const managedWins = new Set<ManagedWinEntry>();

	// Minimized icons strip along bottom of desktop stage (classic Win3.1 minimized desktop icons).
	const minStrip = document.createElement('div');
	minStrip.style.position = 'absolute';
	minStrip.style.left = '10px';
	minStrip.style.right = '10px';
	minStrip.style.bottom = `${bottomInsetPx + 8}px`;
	minStrip.style.display = 'flex';
	minStrip.style.flexWrap = 'wrap';
	minStrip.style.gap = '12px';
	minStrip.style.pointerEvents = 'none';
	minStrip.style.zIndex = '95';
	stage.appendChild(minStrip);

	const focusEntry = (target: ManagedWinEntry | null): void => {
		for (const entry of managedWins) {
			const active = entry === target;
			entry.setFocused(active);
			if (active) {
				entry.el.style.zIndex = String(++zCounter);
			}
		}
	};

	const bringToFront = (el: HTMLElement): void => {
		el.style.zIndex = String(++zCounter);
		for (const entry of managedWins) {
			entry.setFocused(entry.el === el);
		}
	};

	const sessionApi: DesktopAPI = {
		...outerApi,
		openWindow(spec) {
			const stageW = Math.max(480, stage.clientWidth || 1024);
			const stageH = Math.max(320, (stage.clientHeight || 680) - bottomInsetPx);
			const wantW = Math.min(Math.max(spec.minWidth ?? 240, spec.width ?? 640), Math.max(260, stageW - 16));
			const wantH = Math.min(Math.max(spec.minHeight ?? 160, spec.height ?? 440), Math.max(180, stageH - 16));

			const offsetStep = (cascadeIndex++ % 7) * 26;
			let initLeft = spec.x ?? (spec.position === 'center' ? Math.round((stageW - wantW) / 2) : 34 + offsetStep);
			let initTop = spec.y ?? (spec.position === 'center' ? Math.round((stageH - wantH) / 2) : 24 + offsetStep);
			initLeft = Math.max(4, Math.min(Math.max(4, stageW - wantW - 4), initLeft));
			initTop = Math.max(4, Math.min(Math.max(4, stageH - wantH - 4), initTop));

			// Inside Win3.1 sessions, always wrap in authentic Win3.1 chrome (even for frameless DWM apps).
			const useNativeFrame = era === 'win31' || !spec.frameless;

			const winEl = document.createElement('div');
			winEl.style.position = 'absolute';
			winEl.style.left = `${initLeft}px`;
			winEl.style.top = `${initTop}px`;
			winEl.style.width = `${wantW}px`;
			winEl.style.height = `${wantH}px`;
			winEl.style.minWidth = `${spec.minWidth ?? 200}px`;
			winEl.style.minHeight = `${spec.minHeight ?? 140}px`;
			winEl.style.display = 'flex';
			winEl.style.flexDirection = 'column';
			winEl.style.boxSizing = 'border-box';
			winEl.style.zIndex = String(++zCounter);
			winEl.style.fontFamily = palette.fontFamily;
			winEl.style.fontSize = palette.fontSize;

			if (useNativeFrame) {
				winEl.style.background = palette.frameBg;
				winEl.style.border = palette.border;
				winEl.style.boxShadow = palette.frameShadow;
				winEl.style.borderRadius = palette.borderRadius;
				winEl.style.padding = palette.isWin31 ? '3px' : palette.isClassic ? '2px' : '0';
				winEl.style.overflow = 'hidden';
				if (era === 'win7') {
					winEl.style.backdropFilter = 'blur(8px)';
				}
			} else {
				winEl.style.background = 'transparent';
				winEl.style.overflow = 'visible';
			}

			let titleText = spec.title;
			let iconSrc = spec.icon || getWindowsEraIcon(era, 'executable');
			let focused = true;
			let maximized = false;
			let minimized = false;
			let keepAbove = false;
			let closed = false;
			let cleanupFn: (() => void) | void;
			let savedRect = { left: initLeft, top: initTop, width: wantW, height: wantH };
			const stateListeners = new Set<(state: { maximized: boolean; focused: boolean }) => void>();

			const emitState = (): void => {
				for (const listener of stateListeners) {
					try {
						listener({ maximized, focused });
					} catch {
						// Ignore listener error.
					}
				}
			};

			// Minimized icon button on stage strip.
			const minIconBtn = document.createElement('button');
			minIconBtn.type = 'button';
			minIconBtn.style.pointerEvents = 'auto';
			minIconBtn.style.display = 'none';
			minIconBtn.style.flexDirection = 'column';
			minIconBtn.style.alignItems = 'center';
			minIconBtn.style.gap = '2px';
			minIconBtn.style.width = '76px';
			minIconBtn.style.padding = '2px';
			minIconBtn.style.border = 'none';
			minIconBtn.style.background = 'transparent';
			minIconBtn.style.cursor = 'pointer';
			minIconBtn.style.fontFamily = palette.fontFamily;
			minIconBtn.style.fontSize = '11px';
			minIconBtn.style.color = '#ffffff';

			const minIconImg = document.createElement('img');
			minIconImg.src = iconSrc;
			minIconImg.width = 28;
			minIconImg.height = 28;
			minIconImg.alt = '';
			minIconImg.style.imageRendering = palette.isClassic ? 'pixelated' : 'auto';
			minIconImg.draggable = false;

			const minIconLbl = document.createElement('span');
			minIconLbl.textContent = titleText;
			minIconLbl.style.background = palette.isWin31 ? '#000080' : 'rgba(0,0,0,0.65)';
			minIconLbl.style.color = '#ffffff';
			minIconLbl.style.padding = '0 3px';
			minIconLbl.style.maxWidth = '74px';
			minIconLbl.style.overflow = 'hidden';
			minIconLbl.style.textOverflow = 'ellipsis';
			minIconLbl.style.whiteSpace = 'nowrap';

			minIconBtn.append(minIconImg, minIconLbl);
			minStrip.appendChild(minIconBtn);

			let titleBarEl: HTMLDivElement | null = null;
			let titleSpanEl: HTMLSpanElement | null = null;
			let titleIconEl: HTMLImageElement | null = null;
			let maxBtnEl: HTMLButtonElement | null = null;
			const controlsEl = document.createElement('div');
			controlsEl.style.display = 'flex';
			controlsEl.style.alignItems = 'center';
			controlsEl.style.gap = palette.isWin31 ? '0' : '2px';
			controlsEl.style.flexShrink = '0';

			const contentEl = document.createElement('div');
			contentEl.style.position = 'relative';
			contentEl.style.flex = '1';
			contentEl.style.minHeight = '0';
			contentEl.style.width = '100%';
			contentEl.style.overflow = 'hidden';
			contentEl.style.display = 'flex';
			contentEl.style.flexDirection = 'column';
			if (useNativeFrame) {
				contentEl.style.background = palette.isClassic ? '#c0c0c0' : '#ffffff';
			}

			const makeFrameBtn = (glyph: string, label: string, isClose = false): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.title = label;
				btn.setAttribute('aria-label', label);
				btn.textContent = glyph;
				btn.style.cursor = 'pointer';
				btn.style.padding = '0';
				btn.style.margin = '0';
				btn.style.flexShrink = '0';
				btn.style.fontFamily = palette.fontFamily;
				if (palette.isWin31) {
					btn.style.width = '20px';
					btn.style.height = '19px';
					btn.style.border = '1px solid #000000';
					btn.style.borderTop = 'none';
					btn.style.borderBottom = 'none';
					btn.style.background = '#c0c0c0';
					btn.style.color = '#000000';
					btn.style.fontSize = '10px';
					btn.style.fontWeight = '700';
					btn.style.lineHeight = '1';
					btn.style.boxShadow = 'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080';
				} else if (palette.isClassic) {
					btn.style.width = '16px';
					btn.style.height = '14px';
					btn.style.border = '1px solid #404040';
					btn.style.background = '#c0c0c0';
					btn.style.color = '#000000';
					btn.style.fontSize = '10px';
					btn.style.fontWeight = '700';
					btn.style.lineHeight = '1';
					btn.style.boxShadow = 'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080';
				} else if (era === 'winxp') {
					btn.style.width = '21px';
					btn.style.height = '21px';
					btn.style.border = '1px solid #ffffff';
					btn.style.borderRadius = '3px';
					btn.style.background = isClose
						? 'linear-gradient(to bottom, #e86b56, #c8331c)'
						: 'linear-gradient(to bottom, #5596f8, #225ad9)';
					btn.style.color = '#ffffff';
					btn.style.fontSize = '11px';
					btn.style.fontWeight = '700';
					btn.style.lineHeight = '1';
				} else {
					btn.style.width = '32px';
					btn.style.height = `${palette.titleHeight}px`;
					btn.style.border = 'none';
					btn.style.background = 'transparent';
					btn.style.color = palette.titleColorActive;
					btn.style.fontSize = '12px';
					btn.addEventListener('mouseenter', () => {
						btn.style.background = isClose ? '#e81123' : 'rgba(128,128,128,0.22)';
						if (isClose) btn.style.color = '#ffffff';
					});
					btn.addEventListener('mouseleave', () => {
						btn.style.background = 'transparent';
						btn.style.color = focused ? palette.titleColorActive : palette.titleColorInactive;
					});
				}
				btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
				return btn;
			};

			const bindDragOnHandle = (handle: HTMLElement): (() => void) => {
				const onDown = (ev: PointerEvent): void => {
					if (ev.button !== 0 || maximized) return;
					if ((ev.target as HTMLElement)?.closest('button')) return;
					ev.preventDefault();
					focusEntry(entry);
					const sx = ev.clientX;
					const sy = ev.clientY;
					const ol = winEl.offsetLeft;
					const ot = winEl.offsetTop;
					const winW = winEl.offsetWidth;
					const curW = Math.max(320, stage.clientWidth);
					const curH = Math.max(200, stage.clientHeight - bottomInsetPx);
					const useOutline = palette.isWin31 || palette.isClassic;
					const startRect = winEl.getBoundingClientRect();
					let outlineEl: HTMLDivElement | null = null;
					let pendingLeft = ol;
					let pendingTop = ot;
					let didMove = false;
					let moveRaf = 0;
					const flushMove = (): void => {
						moveRaf = 0;
						if (useOutline) {
							if (!outlineEl) {
								outlineEl = createClassicFloatingDragOutline(startRect);
							}
							if (outlineEl) {
								outlineEl.style.left = `${Math.round(startRect.left + (pendingLeft - ol))}px`;
								outlineEl.style.top = `${Math.round(startRect.top + (pendingTop - ot))}px`;
							}
						} else {
							winEl.style.left = `${pendingLeft}px`;
							winEl.style.top = `${pendingTop}px`;
						}
					};
					const onMove = (me: PointerEvent): void => {
						pendingLeft = Math.max(-winW + 80, Math.min(curW - 80, ol + (me.clientX - sx)));
						pendingTop = Math.max(0, Math.min(curH - 28, ot + (me.clientY - sy)));
						didMove = true;
						if (!moveRaf) moveRaf = requestAnimationFrame(flushMove);
					};
					const onUp = (): void => {
						if (moveRaf) {
							cancelAnimationFrame(moveRaf);
							flushMove();
						}
						if (outlineEl) {
							outlineEl.remove();
							outlineEl = null;
						}
						if (useOutline && didMove) {
							winEl.style.left = `${pendingLeft}px`;
							winEl.style.top = `${pendingTop}px`;
						}
						window.removeEventListener('pointermove', onMove);
						window.removeEventListener('pointerup', onUp);
						window.removeEventListener('pointercancel', onUp);
						window.removeEventListener('blur', onUp);
					};
					window.addEventListener('pointermove', onMove);
					window.addEventListener('pointerup', onUp);
					window.addEventListener('pointercancel', onUp);
					window.addEventListener('blur', onUp);
				};
				handle.addEventListener('pointerdown', onDown);
				return () => handle.removeEventListener('pointerdown', onDown);
			};

			const restoreFromMinimized = (): void => {
				minimized = false;
				winEl.style.display = 'flex';
				minIconBtn.style.display = 'none';
				focusEntry(entry);
			};

			minIconBtn.addEventListener('click', restoreFromMinimized);
			minIconBtn.addEventListener('dblclick', restoreFromMinimized);

			const doMinimize = (): void => {
				minimized = true;
				winEl.style.display = 'none';
				minIconBtn.style.display = 'flex';
				focused = false;
				emitState();
			};

			const doToggleMaximize = (): void => {
				if (spec.resizable === false) return;
				if (!maximized) {
					savedRect = {
						left: winEl.offsetLeft,
						top: winEl.offsetTop,
						width: winEl.offsetWidth,
						height: winEl.offsetHeight,
					};
					winEl.style.left = '0px';
					winEl.style.top = '0px';
					winEl.style.width = '100%';
					winEl.style.height = bottomInsetPx > 0 ? `calc(100% - ${bottomInsetPx}px)` : '100%';
					maximized = true;
					if (maxBtnEl) maxBtnEl.textContent = palette.isWin31 ? '\u25c6' : '\u2750';
				} else {
					winEl.style.left = `${savedRect.left}px`;
					winEl.style.top = `${savedRect.top}px`;
					winEl.style.width = `${savedRect.width}px`;
					winEl.style.height = `${savedRect.height}px`;
					maximized = false;
					if (maxBtnEl) maxBtnEl.textContent = palette.isWin31 ? '\u25b2' : '\u25a1';
				}
				emitState();
			};

			const doClose = (): void => {
				if (closed) return;
				if (spec.beforeClose && !spec.beforeClose()) return;
				closed = true;
				managedWins.delete(entry);
				try {
					cleanupFn?.();
				} catch {
					// Ignore cleanup errors.
				}
				minIconBtn.remove();
				winEl.remove();
			};

			if (useNativeFrame) {
				titleBarEl = document.createElement('div');
				titleBarEl.style.display = 'flex';
				titleBarEl.style.alignItems = 'center';
				titleBarEl.style.height = `${palette.titleHeight}px`;
				titleBarEl.style.background = palette.titleBgActive;
				titleBarEl.style.color = palette.titleColorActive;
				titleBarEl.style.fontWeight = palette.isModern ? '400' : '700';
				titleBarEl.style.fontSize = palette.isWin31 ? '12px' : palette.fontSize;
				titleBarEl.style.cursor = 'move';
				titleBarEl.style.flexShrink = '0';
				titleBarEl.style.userSelect = 'none';
				if (palette.isWin31) {
					titleBarEl.style.borderBottom = '1px solid #000000';
				} else if (palette.isClassic) {
					titleBarEl.style.padding = '0 3px';
					titleBarEl.style.gap = '4px';
				} else {
					titleBarEl.style.paddingLeft = '8px';
					titleBarEl.style.gap = '6px';
				}

				if (palette.isWin31) {
					const sysBtn = makeFrameBtn('\u2015', 'System Menu (Double-click to Close)');
					sysBtn.style.borderLeft = 'none';
					sysBtn.addEventListener('dblclick', (ev) => {
						ev.stopPropagation();
						doClose();
					});
					sysBtn.addEventListener('click', (ev) => {
						ev.stopPropagation();
						doClose();
					});

					titleSpanEl = document.createElement('span');
					titleSpanEl.textContent = titleText;
					titleSpanEl.style.flex = '1';
					titleSpanEl.style.textAlign = 'center';
					titleSpanEl.style.overflow = 'hidden';
					titleSpanEl.style.textOverflow = 'ellipsis';
					titleSpanEl.style.whiteSpace = 'nowrap';
					titleSpanEl.style.padding = '0 6px';

					const minB = makeFrameBtn('\u25bc', 'Minimize');
					minB.addEventListener('click', (ev) => {
						ev.stopPropagation();
						doMinimize();
					});
					controlsEl.appendChild(minB);

					if (spec.resizable !== false) {
						maxBtnEl = makeFrameBtn('\u25b2', 'Maximize');
						maxBtnEl.style.borderRight = 'none';
						maxBtnEl.addEventListener('click', (ev) => {
							ev.stopPropagation();
							doToggleMaximize();
						});
						controlsEl.appendChild(maxBtnEl);
					} else {
						minB.style.borderRight = 'none';
					}

					titleBarEl.append(sysBtn, titleSpanEl, controlsEl);
				} else {
					titleIconEl = document.createElement('img');
					titleIconEl.src = iconSrc;
					titleIconEl.width = 16;
					titleIconEl.height = 16;
					titleIconEl.alt = '';
					titleIconEl.style.flexShrink = '0';
					titleIconEl.style.imageRendering = palette.isClassic ? 'pixelated' : 'auto';
					titleIconEl.draggable = false;

					titleSpanEl = document.createElement('span');
					titleSpanEl.textContent = titleText;
					titleSpanEl.style.flex = '1';
					titleSpanEl.style.overflow = 'hidden';
					titleSpanEl.style.textOverflow = 'ellipsis';
					titleSpanEl.style.whiteSpace = 'nowrap';

					const minB = makeFrameBtn('_', 'Minimize');
					minB.addEventListener('click', (ev) => {
						ev.stopPropagation();
						doMinimize();
					});
					controlsEl.appendChild(minB);

					if (spec.resizable !== false) {
						maxBtnEl = makeFrameBtn('\u25a1', 'Maximize');
						maxBtnEl.addEventListener('click', (ev) => {
							ev.stopPropagation();
							doToggleMaximize();
						});
						controlsEl.appendChild(maxBtnEl);
					}

					const closeB = makeFrameBtn('\u00d7', 'Close', true);
					closeB.addEventListener('click', (ev) => {
						ev.stopPropagation();
						doClose();
					});
					controlsEl.appendChild(closeB);

					titleBarEl.append(titleIconEl, titleSpanEl, controlsEl);
				}

				bindDragOnHandle(titleBarEl);
				titleBarEl.addEventListener('dblclick', (ev) => {
					if ((ev.target as HTMLElement)?.closest('button')) return;
					doToggleMaximize();
				});
				winEl.appendChild(titleBarEl);
			}

			winEl.appendChild(contentEl);

			if (spec.resizable !== false) {
				const grip = document.createElement('div');
				grip.style.position = 'absolute';
				grip.style.right = '0';
				grip.style.bottom = '0';
				grip.style.width = '12px';
				grip.style.height = '12px';
				grip.style.cursor = 'nwse-resize';
				grip.style.zIndex = '40';
				grip.addEventListener('pointerdown', (ev) => {
					if (maximized) return;
					ev.preventDefault();
					ev.stopPropagation();
					focusEntry(entry);
					const sx = ev.clientX;
					const sy = ev.clientY;
					const ow = winEl.offsetWidth;
					const oh = winEl.offsetHeight;
					const maxW = Math.max(320, stage.clientWidth) - winEl.offsetLeft;
					const maxH = Math.max(200, stage.clientHeight - bottomInsetPx) - winEl.offsetTop;
					let pendingW = ow;
					let pendingH = oh;
					let resizeRaf = 0;
					const flushResize = (): void => {
						resizeRaf = 0;
						winEl.style.width = `${pendingW}px`;
						winEl.style.height = `${pendingH}px`;
					};
					const onMove = (me: PointerEvent): void => {
						pendingW = Math.max(spec.minWidth ?? 200, Math.min(maxW, ow + (me.clientX - sx)));
						pendingH = Math.max(spec.minHeight ?? 140, Math.min(maxH, oh + (me.clientY - sy)));
						if (!resizeRaf) resizeRaf = requestAnimationFrame(flushResize);
					};
					const onUp = (): void => {
						if (resizeRaf) {
							cancelAnimationFrame(resizeRaf);
							flushResize();
						}
						window.removeEventListener('pointermove', onMove);
						window.removeEventListener('pointerup', onUp);
					};
					window.addEventListener('pointermove', onMove);
					window.addEventListener('pointerup', onUp);
				});
				winEl.appendChild(grip);
			}

			const entry: ManagedWinEntry = {
				el: winEl,
				setFocused(isActive) {
					focused = isActive;
					if (titleBarEl) {
						titleBarEl.style.background = isActive ? palette.titleBgActive : palette.titleBgInactive;
						titleBarEl.style.color = isActive ? palette.titleColorActive : palette.titleColorInactive;
					}
					emitState();
				},
				close: doClose,
			};

			managedWins.add(entry);
			winEl.addEventListener('pointerdown', () => focusEntry(entry));
			stage.appendChild(winEl);
			focusEntry(entry);

			const desktopWin: DesktopWindow = {
				element: winEl,
				content: contentEl,
				controls: controlsEl,
				setTitle(nextTitle: string) {
					titleText = nextTitle;
					if (titleSpanEl) titleSpanEl.textContent = nextTitle;
					minIconLbl.textContent = nextTitle;
				},
				setIcon(nextIcon: string) {
					iconSrc = nextIcon;
					if (titleIconEl) titleIconEl.src = nextIcon;
					minIconImg.src = nextIcon;
				},
				setAppId() {},
				setSize(w: number, h: number) {
					if (maximized) return;
					const curW = Math.max(320, stage.clientWidth);
					const curH = Math.max(200, stage.clientHeight - bottomInsetPx);
					winEl.style.width = `${Math.max(spec.minWidth ?? 160, Math.min(curW - 8, w))}px`;
					winEl.style.height = `${Math.max(spec.minHeight ?? 120, Math.min(curH - 8, h))}px`;
				},
				setGeometryHints() {},
				attachClientPaint() {
					return {
						beginFrame() {
							return undefined;
						},
						presentComplete() {
							return false;
						},
						invalidate() {},
						dispose() {},
					};
				},
				focus() {
					if (minimized) restoreFromMinimized();
					else focusEntry(entry);
				},
				minimize: doMinimize,
				toggleMaximize: doToggleMaximize,
				isMaximized: () => maximized,
				isFocused: () => focused,
				onStateChange(listener) {
					stateListeners.add(listener);
					return () => stateListeners.delete(listener);
				},
				bindDrag: bindDragOnHandle,
				beginMoveResize() {},
				setKeepAbove(above: boolean) {
					keepAbove = above;
					if (keepAbove) winEl.style.zIndex = String(++zCounter + 200);
				},
				isKeepAbove: () => keepAbove,
				bindTitlebar(handle: HTMLElement) {
					const unbindDrag = bindDragOnHandle(handle);
					const onDbl = (ev: MouseEvent): void => {
						if ((ev.target as HTMLElement)?.closest('button')) return;
						doToggleMaximize();
					};
					handle.addEventListener('dblclick', onDbl);
					return () => {
						unbindDrag();
						handle.removeEventListener('dblclick', onDbl);
					};
				},
				close: doClose,
				setBounds(left: number, top: number, width: number, height: number) {
					if (maximized) return;
					winEl.style.left = `${Math.max(0, left)}px`;
					winEl.style.top = `${Math.max(0, top)}px`;
					winEl.style.width = `${Math.max(160, width)}px`;
					winEl.style.height = `${Math.max(120, height)}px`;
				},
				moveBy(dx: number, dy: number) {
					if (maximized) return;
					winEl.style.left = `${winEl.offsetLeft + dx}px`;
					winEl.style.top = `${winEl.offsetTop + dy}px`;
				},
				setTransientFor() {},
				setModal() {},
			};

			cleanupFn = spec.render(desktopWin);
			return desktopWin;
		},
	};

	return {
		api: sessionApi,
		closeAll() {
			for (const entry of [...managedWins]) {
				entry.close();
			}
			minStrip.remove();
		},
		bringToFront,
	};
}

interface RealExplorerDesktopConfig {
	title: string;
	desktopColor: string;
	wallpaperUrl: string | null;
	windowsDir: string;
}

// the stage color is the ReactOS profile's COLOR_DESKTOP (HKCU\Control Panel\Colors
// Background 33 87 141), shown until the shell paints its wallpaper
const REACTOS_DESKTOP_CONFIG: RealExplorerDesktopConfig = {
	title: 'ReactOS',
	desktopColor: '#21578D',
	wallpaperUrl: null,
	windowsDir: 'C:\\ReactOS',
};

const REACTOS_VM_ID = 'vibedos-reactos';
const REACTOS_SESSION_PREFIX = '/home/user/.vibedos/reactos';

// drive C: of the session is the ReactOS VM disk, read lazily over its extent catalog with
// writes kept in memory; the kernel gets the installed system's hives
async function prepareReactOsSession(baseFs: NtFsLike): Promise<{ ntKernel: NtKernel; images: ReactOsShellImages }> {
	const vm = vibeBoxStore.getVms().find((v) => v.id === REACTOS_VM_ID);
	if (!vm) throw new Error(`the ReactOS VM preset (${REACTOS_VM_ID}) is missing from vibeBox`);
	const mount = registerPresetVmDisk(vm);
	const driveC = `${REACTOS_SESSION_PREFIX}/drive_c`;
	const fs = createReactOsDriveFs(createVmMountedNtFs(baseFs, mount, REACTOS_SESSION_PREFIX), driveC);
	const images = await loadReactOsShellImages(fs, driveC);
	if (!images) throw new Error('no ReactOS install (C:\\ReactOS\\explorer.exe and its shell DLLs) on the ReactOS VM disk');
	const ntKernel = new NtKernel(fs, REACTOS_SESSION_PREFIX);
	await ntKernel.init();
	await mountReactOsHives(ntKernel.registry, fs, driveC);
	return { ntKernel, images };
}

const REAL_EXPLORER_DESKTOP_CONFIGS: Readonly<Record<Win32CompatProfile, RealExplorerDesktopConfig>> = {
	win95: {
		title: 'Windows 95',
		desktopColor: '#008080',
		wallpaperUrl: null,
		windowsDir: 'C:\\WINDOWS',
	},
	win98: {
		title: 'Windows 98',
		desktopColor: '#008080',
		wallpaperUrl: null,
		windowsDir: 'C:\\WINDOWS',
	},
	winme: {
		title: 'Windows ME',
		desktopColor: '#008080',
		wallpaperUrl: null,
		windowsDir: 'C:\\WINDOWS',
	},
	winnt4: {
		title: 'Windows NT 4.0',
		desktopColor: '#008080',
		wallpaperUrl: null,
		windowsDir: 'C:\\WINNT',
	},
	win2k: {
		title: 'Windows 2000',
		desktopColor: '#3A6EA5',
		wallpaperUrl: null,
		windowsDir: 'C:\\WINNT',
	},
	winxp: {
		title: 'Windows XP',
		desktopColor: '#3B6EA5',
		wallpaperUrl: '/icons/windows-real/wallpapers/winxp-bliss.jpg',
		windowsDir: 'C:\\WINDOWS',
	},
	win7: {
		title: 'Windows 7',
		desktopColor: '#1B5E9E',
		wallpaperUrl: '/icons/windows-real/wallpapers/win7-img0.jpg',
		windowsDir: 'C:\\Windows',
	},
	win81: {
		title: 'Windows 8.1',
		desktopColor: '#180052',
		wallpaperUrl: '/icons/windows-real/wallpapers/win81-img0.jpg',
		windowsDir: 'C:\\Windows',
	},
	win10: {
		title: 'Windows 10',
		desktopColor: '#0067B8',
		wallpaperUrl: '/icons/windows-real/wallpapers/win10-img0.jpg',
		windowsDir: 'C:\\Windows',
	},
	win11: {
		title: 'Windows 11',
		desktopColor: '#0B4EA2',
		wallpaperUrl: '/icons/windows-real/wallpapers/win11-img0.jpg',
		windowsDir: 'C:\\Windows',
	},
};

const REMOTE_EXPLORER_EDITIONS = new Set<Win32CompatProfile>(['win7', 'win81', 'win10', 'win11']);

export type RealProgmanDesktopEdition = 'win101' | 'win20' | 'win30' | 'win31' | 'winnt31' | 'winnt351';

interface ProgmanAppItem {
	label: string;
	command: string;
	icon: string;
	portableAppId?: string;
	portableOsId?: string;
	portableVersionId?: string;
	win31Applet?: 'winfile' | 'clock' | 'calendar' | 'cardfile' | 'supermium' | 'catalog';
	folderPath?: string;
}

interface ProgmanGroupDef {
	id: string;
	title: string;
	grpFile: string;
	openByDefault?: boolean;
	items: readonly ProgmanAppItem[];
}

interface RealProgmanDesktopConfig {
	title: string;
	desktopColor: string;
	desktopPattern: string;
	windowsDir: string;
	catalogOsId: string;
	compatProfile: Win32CompatProfile;
	groups: readonly ProgmanGroupDef[];
}

interface UnifiedMasterShortcutSpec {
	label: string;
	command: string;
	iconRole: WindowsEraIconRole;
	portableAppId?: string;
	portableOsId?: string;
	portableVersionId?: string;
}

const UNIFIED_MASTER_GAMES: readonly UnifiedMasterShortcutSpec[] = [
	{ label: 'Solitaire', command: 'sol.exe', iconRole: 'solitaire' },
	{ label: 'Minesweeper', command: 'winmine.exe', iconRole: 'minesweeper' },
	{ label: 'FreeCell', command: 'freecell.exe', iconRole: 'solitaire' },
	{ label: 'Hearts', command: 'mshearts.exe', iconRole: 'hearts' },
	{ label: 'Spider Solitaire', command: 'spider.exe', iconRole: 'solitaire' },
	{ label: '3D Pinball Space Cadet', command: 'pinball.exe', iconRole: 'games' },
	{ label: 'SkiFree', command: 'skifree', iconRole: 'skifree', portableAppId: 'skifree', portableOsId: 'win31', portableVersionId: 'win32-freeware' },
	{ label: 'Hover!', command: 'hover', iconRole: 'games', portableAppId: 'hover', portableOsId: 'win95', portableVersionId: 'win95' },
	{ label: 'Doom', command: 'doom.exe', iconRole: 'games' },
	{ label: 'Cave Story', command: 'cavestory', iconRole: 'games', portableAppId: 'cavestory', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Freeciv', command: 'freeciv', iconRole: 'games', portableAppId: 'freeciv', portableOsId: 'win2k', portableVersionId: 'win2k-2.1.11' },
	{ label: 'NetHack', command: 'nethack', iconRole: 'games', portableAppId: 'nethack', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Entertainment Pack', command: 'bowep', iconRole: 'games', portableAppId: 'bowep', portableOsId: 'win30', portableVersionId: 'win30' },
	{ label: 'Microsoft Games', command: 'microsoft-games', iconRole: 'games', portableAppId: 'microsoft-games', portableOsId: 'win95', portableVersionId: 'win95' },
	{ label: 'MSN Gaming Zone', command: 'msn-gaming-zone', iconRole: 'games', portableAppId: 'msn-gaming-zone', portableOsId: 'winme', portableVersionId: 'winme' },
	{ label: 'DOS Games & Demos', command: 'dos-games', iconRole: 'games', portableAppId: 'dos-games', portableOsId: 'msdos', portableVersionId: 'msdos' },
	{ label: 'Minecraft 1.12.2', command: 'minecraft', iconRole: 'games' },
];

const UNIFIED_MASTER_ACCESSORIES: readonly UnifiedMasterShortcutSpec[] = [
	{ label: 'Notepad', command: 'notepad.exe', iconRole: 'notepad' },
	{ label: 'Notepad++', command: 'notepadpp', iconRole: 'notepad', portableAppId: 'notepadpp', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'WordPad', command: 'wordpad.exe', iconRole: 'write' },
	{ label: 'Paint', command: 'mspaint.exe', iconRole: 'paint' },
	{ label: 'Calculator', command: 'calc.exe', iconRole: 'calc' },
	{ label: 'Character Map', command: 'charmap.exe', iconRole: 'charmap' },
	{ label: 'Media Player', command: 'mplay32.exe', iconRole: 'media' },
	{ label: 'Windows Media Player', command: 'windows-media-player', iconRole: 'media', portableAppId: 'windows-media-player', portableOsId: 'winxp', portableVersionId: 'winxp' },
	{ label: 'Windows Movie Maker', command: 'movie-maker', iconRole: 'media', portableAppId: 'movie-maker', portableOsId: 'winxp', portableVersionId: 'winxp' },
	{ label: 'Sound Recorder', command: 'sndrec32', iconRole: 'volume', portableAppId: 'sndrec32', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Volume Control', command: 'sndvol32.exe', iconRole: 'volume' },
	{ label: 'Snipping Tool', command: 'snippingtool.exe', iconRole: 'paint' },
	{ label: 'On-Screen Keyboard', command: 'osk.exe', iconRole: 'accessories' },
	{ label: 'HyperTerminal', command: 'hypertrm', iconRole: 'terminal', portableAppId: 'hypertrm', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Command Prompt', command: 'cmd.exe', iconRole: 'terminal' },
];

const UNIFIED_MASTER_APPS: readonly UnifiedMasterShortcutSpec[] = [
	{ label: 'Internet Explorer', command: 'internet-explorer', iconRole: 'browser', portableAppId: 'internet-explorer', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'RetroZilla', command: 'retrozilla', iconRole: 'browser', portableAppId: 'retrozilla', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'K-Meleon', command: 'kmforwin2k', iconRole: 'browser', portableAppId: 'kmforwin2k', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Lynx Browser', command: 'lynx', iconRole: 'browser', portableAppId: 'lynx', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Outlook Express', command: 'outlook-express', iconRole: 'browser', portableAppId: 'outlook-express', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Notepad++', command: 'notepadpp', iconRole: 'notepad', portableAppId: 'notepadpp', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'GIMP 2.0', command: 'gimp', iconRole: 'paint', portableAppId: 'gimp', portableOsId: 'win2k', portableVersionId: 'win2k-2.0' },
	{ label: 'Inkscape', command: 'inkscape', iconRole: 'paint', portableAppId: 'inkscape', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'XaoS', command: 'xaos', iconRole: 'paint', portableAppId: 'xaos', portableOsId: 'win2k', portableVersionId: 'win2k-3.1' },
	{ label: 'Blender 2.04', command: 'blender', iconRole: 'paint', portableAppId: 'blender', portableOsId: 'win2k', portableVersionId: 'win2k-2.04' },
	{ label: 'Blender 1.60', command: 'blender160', iconRole: 'paint', portableAppId: 'blender', portableOsId: 'win2k', portableVersionId: 'win2k-1.60' },
	{ label: 'POV-Ray 3.5', command: 'povray', iconRole: 'paint', portableAppId: 'povray', portableOsId: 'win95', portableVersionId: 'win95-3.5' },
	{ label: 'Audacity', command: 'audacity', iconRole: 'media', portableAppId: 'audacity', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'VLC Media Player', command: 'vlc', iconRole: 'media', portableAppId: 'vlc', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Winamp', command: 'winamp', iconRole: 'media', portableAppId: 'winamp', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'MilkyTracker', command: 'milkytracker', iconRole: 'media', portableAppId: 'milkytracker', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Windows Movie Maker', command: 'movie-maker', iconRole: 'media', portableAppId: 'movie-maker', portableOsId: 'winxp', portableVersionId: 'winxp' },
	{ label: 'Windows Media Player', command: 'windows-media-player', iconRole: 'media', portableAppId: 'windows-media-player', portableOsId: 'winxp', portableVersionId: 'winxp' },
	{ label: 'Dev-C++', command: 'dev-cpp', iconRole: 'executable', portableAppId: 'dev-cpp', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'FASM', command: 'fasm', iconRole: 'executable', portableAppId: 'fasm', portableOsId: 'win95', portableVersionId: 'win95-17332' },
	{ label: 'IDA Free', command: 'idafree', iconRole: 'executable', portableAppId: 'idafree', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Python 2.0', command: 'python', iconRole: 'executable', portableAppId: 'python', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Borland Dev Suite', command: 'borland', iconRole: 'executable', portableAppId: 'borland', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'JASSPA MicroEmacs', command: 'jasspa', iconRole: 'notepad', portableAppId: 'jasspa', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Foxit Reader', command: 'foxit', iconRole: 'write', portableAppId: 'foxit', portableOsId: 'win7', portableVersionId: 'win7' },
	{ label: 'Microsoft Office', command: 'microsoft-office', iconRole: 'write', portableAppId: 'microsoft-office', portableOsId: 'winme', portableVersionId: 'winme' },
	{ label: 'WinRAR', command: 'winrar', iconRole: 'file-manager', portableAppId: 'winrar', portableOsId: 'win7', portableVersionId: 'win7' },
	{ label: 'WinZip', command: 'winzip', iconRole: 'file-manager', portableAppId: 'winzip', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Everything Search', command: 'everything', iconRole: 'file-manager', portableAppId: 'everything', portableOsId: 'win7', portableVersionId: 'win7' },
	{ label: 'HyperTerminal', command: 'hypertrm', iconRole: 'terminal', portableAppId: 'hypertrm', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Cinebench 2000', command: 'cinebench', iconRole: 'system-tools', portableAppId: 'cinebench', portableOsId: 'win2k', portableVersionId: 'win2k-2000' },
	{ label: 'MadOnion 3DMark', command: 'madonion', iconRole: 'system-tools', portableAppId: 'madonion', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Super PI', command: 'superpi', iconRole: 'system-tools', portableAppId: 'superpi', portableOsId: 'win95', portableVersionId: 'win95' },
	{ label: 'PCE Emulator', command: 'pce', iconRole: 'computer', portableAppId: 'pce', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'PicoXT', command: 'picoxt', iconRole: 'computer', portableAppId: 'picoxt', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'Inferno OS', command: 'inferno', iconRole: 'computer', portableAppId: 'inferno', portableOsId: 'win2k', portableVersionId: 'win2k' },
	{ label: 'COMMAND.COM', command: 'dos-shell', iconRole: 'terminal', portableAppId: 'dos-shell', portableOsId: 'msdos', portableVersionId: 'msdos' },
];

function buildProgmanGroupsForEdition(edition: RealProgmanDesktopEdition): readonly ProgmanGroupDef[] {
	const isNt = edition === 'winnt31' || edition === 'winnt351';
	const w31 = (role: WindowsEraIconRole): string => getWindowsEraIcon('win31', role);
	const normalizeCmdKey = (item: ProgmanAppItem): string =>
		`${item.command.trim().toLowerCase().replace(/\.exe$/i, '')}::${item.portableVersionId ?? ''}`;
	const appendUnique = (target: ProgmanAppItem[], items: readonly ProgmanAppItem[]): void => {
		const seen = new Set(target.map(normalizeCmdKey));
		for (const item of items) {
			const key = normalizeCmdKey(item);
			if (seen.has(key)) continue;
			seen.add(key);
			target.push(item);
		}
	};
	const toProgmanItems = (specs: readonly UnifiedMasterShortcutSpec[]): ProgmanAppItem[] =>
		specs.map((s) => ({
			label: edition === 'win101' || edition === 'win20' ? `${s.command.toUpperCase()} (${s.label})` : s.label,
			command: s.command,
			icon: w31(s.iconRole),
			portableAppId: s.portableAppId,
			portableOsId: s.portableOsId,
			portableVersionId: s.portableVersionId,
		}));
	const universalByCategory = (cat: 'accessories' | 'games' | 'system' | 'applications'): ProgmanAppItem[] =>
		UNIVERSAL_WINDOWS_PROGRAMS.filter((p) => p.category === cat).map((p) => ({
			label: edition === 'win101' || edition === 'win20' ? `${p.exeName} (${p.label})` : p.label,
			command: p.command,
			icon: w31(p.iconRole),
			portableAppId: p.portableAppId,
		}));

	const mainItems: ProgmanAppItem[] = [
		{ label: 'File Manager', command: 'winfile.exe', win31Applet: 'winfile', icon: w31('file-manager') },
		{ label: 'Supermium', command: 'supermium.exe', win31Applet: 'supermium', icon: w31('browser') },
		{ label: 'App Catalog', command: 'catalog.exe', win31Applet: 'catalog', icon: w31('progman-group') },
		{ label: 'Control Panel', command: 'control.exe', icon: w31('control-panel') },
		{ label: 'Print Manager', command: 'control.exe', icon: w31('printer') },
		{ label: 'Clipboard Viewer', command: 'clipbrd.exe', icon: w31('clipboard') },
		{
			label: isNt ? 'Command Prompt' : 'MS-DOS Prompt',
			command: 'cmd.exe',
			icon: w31('terminal'),
		},
		{ label: 'PowerShell', command: 'powershell.exe', icon: w31('terminal') },
		{ label: 'Windows Setup', command: 'winver.exe', icon: w31('setup') },
		{ label: 'Read Me', command: 'notepad.exe C:\\WINDOWS\\README.WRI', icon: w31('notepad') },
	];
	appendUnique(mainItems, universalByCategory('system'));

	const accessoriesItems: ProgmanAppItem[] = [
		{ label: 'Write', command: 'wordpad.exe', icon: w31('write') },
		{ label: 'Paintbrush', command: 'mspaint.exe', icon: w31('paint') },
		{ label: 'Notepad', command: 'notepad.exe', icon: w31('notepad') },
		{ label: 'Calculator', command: 'calc.exe', icon: w31('calc') },
		{ label: 'Calendar', command: 'calendar.exe', win31Applet: 'calendar', icon: w31('calendar') },
		{ label: 'Cardfile', command: 'cardfile.exe', win31Applet: 'cardfile', icon: w31('cardfile') },
		{ label: 'Clock', command: 'clock.exe', win31Applet: 'clock', icon: w31('clock') },
		{ label: 'Character Map', command: 'charmap.exe', icon: w31('charmap') },
	];
	appendUnique(accessoriesItems, toProgmanItems(UNIFIED_MASTER_ACCESSORIES));
	appendUnique(accessoriesItems, universalByCategory('accessories'));

	const gamesItems: ProgmanAppItem[] = [];
	appendUnique(gamesItems, toProgmanItems(UNIFIED_MASTER_GAMES));
	appendUnique(gamesItems, universalByCategory('games'));

	const applicationsItems: ProgmanAppItem[] = [
		{ label: 'Supermium', command: 'supermium.exe', win31Applet: 'supermium', icon: w31('browser') },
		{ label: 'App Catalog', command: 'catalog.exe', win31Applet: 'catalog', icon: w31('progman-group') },
	];
	appendUnique(applicationsItems, toProgmanItems(UNIFIED_MASTER_APPS));
	appendUnique(applicationsItems, universalByCategory('applications'));
	appendUnique(applicationsItems, universalByCategory('accessories'));
	appendUnique(applicationsItems, universalByCategory('system'));

	const startupItems: ProgmanAppItem[] = [
		{ label: 'Clock', command: 'clock.exe', win31Applet: 'clock', icon: w31('clock') },
		{
			label: isNt ? 'Command Prompt' : 'MS-DOS Prompt',
			command: 'cmd.exe',
			icon: w31('terminal'),
		},
		{ label: 'Task Manager', command: 'taskmgr.exe', icon: w31('taskmgr') },
		{ label: 'App Catalog', command: 'catalog.exe', win31Applet: 'catalog', icon: w31('progman-group') },
	];

	return [
		{ id: 'main', title: edition === 'win101' ? 'MS-DOS Executive' : 'Main', grpFile: 'MAIN.GRP', openByDefault: true, items: mainItems },
		{ id: 'applications', title: 'Applications', grpFile: 'APPS.GRP', items: applicationsItems },
		{ id: 'accessories', title: 'Accessories', grpFile: 'ACCESSOR.GRP', items: accessoriesItems },
		{ id: 'games', title: 'Games', grpFile: 'GAMES.GRP', items: gamesItems },
		{ id: 'startup', title: 'StartUp', grpFile: 'STARTUP.GRP', items: startupItems },
	];
}

const REAL_PROGMAN_DESKTOP_CONFIGS: Readonly<Record<RealProgmanDesktopEdition, RealProgmanDesktopConfig>> = {
	win101: {
		title: 'Windows 1.01',
		desktopColor: '#008080',
		desktopPattern: 'repeating-linear-gradient(45deg, rgba(255,255,255,0.03) 0 2px, transparent 2px 4px)',
		windowsDir: 'C:\\WINDOWS',
		catalogOsId: 'winnt31',
		compatProfile: 'winnt4',
		groups: buildProgmanGroupsForEdition('win101'),
	},
	win20: {
		title: 'Windows 2.0',
		desktopColor: '#008080',
		desktopPattern: 'repeating-linear-gradient(45deg, rgba(255,255,255,0.03) 0 2px, transparent 2px 4px)',
		windowsDir: 'C:\\WINDOWS',
		catalogOsId: 'winnt31',
		compatProfile: 'winnt4',
		groups: buildProgmanGroupsForEdition('win20'),
	},
	win30: {
		title: 'Windows 3.0',
		desktopColor: '#0055aa',
		desktopPattern:
			'repeating-linear-gradient(45deg, rgba(255,255,255,0.05) 0 2px, transparent 2px 4px), repeating-linear-gradient(-45deg, rgba(0,0,0,0.06) 0 2px, transparent 2px 4px)',
		windowsDir: 'C:\\WINDOWS',
		catalogOsId: 'winnt31',
		compatProfile: 'winnt4',
		groups: buildProgmanGroupsForEdition('win30'),
	},
	win31: {
		title: 'Windows 3.1',
		desktopColor: '#008080',
		desktopPattern: 'repeating-linear-gradient(135deg, rgba(255,255,255,0.04) 0 2px, transparent 2px 6px)',
		windowsDir: 'C:\\WINDOWS',
		catalogOsId: 'winnt31',
		compatProfile: 'winnt4',
		groups: buildProgmanGroupsForEdition('win31'),
	},
	winnt31: {
		title: 'Windows NT 3.1',
		desktopColor: '#008080',
		desktopPattern: 'repeating-linear-gradient(45deg, rgba(0,0,0,0.05) 0 3px, transparent 3px 6px)',
		windowsDir: 'C:\\WINNT',
		catalogOsId: 'winnt31',
		compatProfile: 'winnt4',
		groups: buildProgmanGroupsForEdition('winnt31'),
	},
	winnt351: {
		title: 'Windows NT 3.51',
		desktopColor: '#008080',
		desktopPattern: 'repeating-linear-gradient(45deg, rgba(0,0,0,0.05) 0 3px, transparent 3px 6px)',
		windowsDir: 'C:\\WINNT35',
		catalogOsId: 'winnt351',
		compatProfile: 'winnt4',
		groups: buildProgmanGroupsForEdition('winnt351'),
	},
};

function openWin31FileManager(
	sessionApi: DesktopAPI,
	getNtKernel: () => NtKernel | null,
	initialWinPath: string,
	onLaunchCommand: (command: string) => void,
	onOpenGroup: (grpFile: string) => void,
): DesktopWindow {
	const w31 = (role: WindowsEraIconRole): string => getWindowsEraIcon('win31', role);
	return sessionApi.openWindow({
		title: 'File Manager',
		appId: 'win31-winfile',
		icon: w31('file-manager'),
		width: 640,
		height: 430,
		minWidth: 420,
		minHeight: 280,
		render(win) {
			win.content.style.background = '#c0c0c0';
			win.content.style.fontFamily = '"MS Sans Serif", "Tahoma", Arial, sans-serif';
			win.content.style.fontSize = '11px';
			win.content.style.color = '#000000';
			win.content.style.display = 'flex';
			win.content.style.flexDirection = 'column';

			let currentWinDir = initialWinPath.replace(/\\+$/, '') || 'C:';
			if (/^[A-Za-z]:$/.test(currentWinDir)) currentWinDir += '\\';
			const expandedDirs = new Set<string>(['C:\\', currentWinDir.toUpperCase()]);
			let selectedEntryName: string | null = null;
			let disposed = false;

			// Classic Win3.1 File Manager Menu Bar.
			const menuBar = document.createElement('div');
			menuBar.style.display = 'flex';
			menuBar.style.alignItems = 'center';
			menuBar.style.height = '20px';
			menuBar.style.background = '#ffffff';
			menuBar.style.borderBottom = '1px solid #000000';
			menuBar.style.padding = '0 4px';
			menuBar.style.gap = '2px';
			menuBar.style.flexShrink = '0';

			for (const label of ['File', 'Disk', 'Tree', 'View', 'Options', 'Window', 'Help']) {
				const b = document.createElement('button');
				b.type = 'button';
				b.textContent = label;
				b.style.border = 'none';
				b.style.background = 'transparent';
				b.style.color = '#000000';
				b.style.padding = '1px 6px';
				b.style.cursor = 'pointer';
				b.style.fontFamily = 'inherit';
				b.style.fontSize = '11px';
				b.addEventListener('click', () => {
					if (label === 'View' || label === 'Tree') {
						void refreshAll();
					} else if (label === 'File') {
						onLaunchCommand('cmd.exe');
					}
				});
				menuBar.appendChild(b);
			}

			// Drive bar ([A:] [C:] [D:]) + current path label.
			const driveBar = document.createElement('div');
			driveBar.style.display = 'flex';
			driveBar.style.alignItems = 'center';
			driveBar.style.gap = '4px';
			driveBar.style.padding = '3px 6px';
			driveBar.style.background = '#c0c0c0';
			driveBar.style.borderBottom = '1px solid #808080';
			driveBar.style.flexShrink = '0';

			const pathCaption = document.createElement('span');
			pathCaption.style.marginLeft = '8px';
			pathCaption.style.fontWeight = '700';

			for (const drv of ['A:', 'C:', 'D:']) {
				const drvBtn = document.createElement('button');
				drvBtn.type = 'button';
				drvBtn.style.display = 'inline-flex';
				drvBtn.style.alignItems = 'center';
				drvBtn.style.gap = '3px';
				drvBtn.style.padding = '1px 5px';
				drvBtn.style.background = drv === 'C:' ? '#ffffff' : '#c0c0c0';
				drvBtn.style.border = drv === 'C:' ? '1px solid #000080' : '1px solid #808080';
				drvBtn.style.cursor = 'pointer';
				drvBtn.style.fontFamily = 'inherit';
				drvBtn.style.fontSize = '11px';
				const dImg = document.createElement('img');
				dImg.src = w31('drive');
				dImg.width = 14;
				dImg.height = 14;
				dImg.alt = '';
				dImg.style.imageRendering = 'pixelated';
				drvBtn.append(dImg, document.createTextNode(drv.toLowerCase()));
				drvBtn.addEventListener('click', () => {
					if (drv === 'C:') {
						currentWinDir = 'C:\\';
						expandedDirs.add('C:\\');
						void refreshAll();
					}
				});
				driveBar.appendChild(drvBtn);
			}
			driveBar.appendChild(pathCaption);

			// Inner MDI directory window header.
			const mdiHeader = document.createElement('div');
			mdiHeader.style.height = '18px';
			mdiHeader.style.background = '#000080';
			mdiHeader.style.color = '#ffffff';
			mdiHeader.style.fontWeight = '700';
			mdiHeader.style.fontSize = '11px';
			mdiHeader.style.display = 'flex';
			mdiHeader.style.alignItems = 'center';
			mdiHeader.style.justifyContent = 'center';
			mdiHeader.style.borderBottom = '1px solid #000000';
			mdiHeader.style.flexShrink = '0';

			// Split pane: Directory Tree (left) + File List (right).
			const splitWrap = document.createElement('div');
			splitWrap.style.flex = '1';
			splitWrap.style.minHeight = '0';
			splitWrap.style.display = 'flex';
			splitWrap.style.background = '#ffffff';

			const treePane = document.createElement('div');
			treePane.style.width = '210px';
			treePane.style.minWidth = '140px';
			treePane.style.borderRight = '2px solid #808080';
			treePane.style.overflowY = 'auto';
			treePane.style.padding = '4px';
			treePane.style.boxSizing = 'border-box';

			const listPane = document.createElement('div');
			listPane.style.flex = '1';
			listPane.style.overflowY = 'auto';
			listPane.style.padding = '4px 6px';
			listPane.style.boxSizing = 'border-box';

			splitWrap.append(treePane, listPane);

			// Status bar.
			const statusBar = document.createElement('div');
			statusBar.style.height = '20px';
			statusBar.style.background = '#c0c0c0';
			statusBar.style.borderTop = '1px solid #808080';
			statusBar.style.display = 'flex';
			statusBar.style.alignItems = 'center';
			statusBar.style.justifyContent = 'space-between';
			statusBar.style.padding = '0 8px';
			statusBar.style.fontSize = '11px';
			statusBar.style.flexShrink = '0';

			const statusLeft = document.createElement('span');
			const statusRight = document.createElement('span');
			statusBar.append(statusLeft, statusRight);

			win.content.append(menuBar, driveBar, mdiHeader, splitWrap, statusBar);

			interface DirEntryInfo {
				name: string;
				isDir: boolean;
				size: number;
				winPath: string;
			}

			const readWinDir = async (winDir: string): Promise<DirEntryInfo[]> => {
				const nk = getNtKernel();
				if (!nk) return [];
				const normWin = winDir.replace(/\\+$/, '') || 'C:';
				const posix = nk.objectManager.windowsToPosix(normWin + '\\').replace(/\/+$/, '') || '/';
				try {
					const names = await nk.fs.readdir(posix);
					const out: DirEntryInfo[] = [];
					for (const name of names) {
						if (!name || name === '.' || name === '..') continue;
						const childPosix = posix === '/' ? `/${name}` : `${posix}/${name}`;
						let isDir = false;
						let size = 0;
						try {
							const st = await nk.fs.stat(childPosix);
							isDir = Boolean(st.isDirectory);
							size = st.size ?? 0;
						} catch {
							// Keep defaults.
						}
						const childWin = normWin.endsWith('\\') ? `${normWin}${name}` : `${normWin}\\${name}`;
						out.push({ name, isDir, size, winPath: childWin });
					}
					out.sort((a, b) => {
						if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
						return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
					});
					return out;
				} catch {
					return [];
				}
			};

			const iconForFile = (name: string, isDir: boolean): string => {
				if (isDir) return w31('folder');
				const lower = name.toLowerCase();
				if (lower.endsWith('.exe') || lower.endsWith('.com') || lower.endsWith('.bat')) return w31('executable');
				if (lower.endsWith('.grp')) return w31('progman-group');
				if (lower.endsWith('.ini') || lower.endsWith('.txt') || lower.endsWith('.wri') || lower.endsWith('.log')) {
					return w31('document');
				}
				return w31('document');
			};

			const openEntry = (entry: DirEntryInfo): void => {
				if (entry.isDir) {
					currentWinDir = entry.winPath;
					expandedDirs.add(entry.winPath.toUpperCase());
					const parentKey = entry.winPath.slice(0, entry.winPath.lastIndexOf('\\')).toUpperCase() || 'C:\\';
					expandedDirs.add(parentKey);
					selectedEntryName = null;
					void refreshAll();
					return;
				}
				const lower = entry.name.toLowerCase();
				if (lower.endsWith('.grp')) {
					onOpenGroup(entry.name.toUpperCase());
					return;
				}
				if (lower.endsWith('.exe') || lower.endsWith('.com') || lower.endsWith('.bat')) {
					onLaunchCommand(entry.name);
					return;
				}
				onLaunchCommand(`notepad.exe "${entry.winPath}"`);
			};

			const renderTreeNode = async (winDir: string, label: string, depth: number): Promise<void> => {
				if (disposed) return;
				const key = winDir.replace(/\\+$/, '').toUpperCase() || 'C:';
				const keyWithSlash = key === 'C:' ? 'C:\\' : key;
				const isCurrent =
					currentWinDir.replace(/\\+$/, '').toUpperCase() === key ||
					(currentWinDir.toUpperCase() === 'C:\\' && key === 'C:');
				const isExpanded = expandedDirs.has(keyWithSlash) || expandedDirs.has(key);

				const children = await readWinDir(winDir);
				const subDirs = children.filter((c) => c.isDir);

				const row = document.createElement('div');
				row.style.display = 'flex';
				row.style.alignItems = 'center';
				row.style.gap = '4px';
				row.style.padding = '1px 3px';
				row.style.paddingLeft = `${4 + depth * 14}px`;
				row.style.cursor = 'pointer';
				row.style.whiteSpace = 'nowrap';

				const toggleSpan = document.createElement('span');
				toggleSpan.style.display = 'inline-block';
				toggleSpan.style.width = '11px';
				toggleSpan.style.textAlign = 'center';
				toggleSpan.style.fontFamily = 'monospace';
				toggleSpan.style.fontSize = '10px';
				toggleSpan.textContent = subDirs.length > 0 ? (isExpanded ? '-' : '+') : ' ';
				toggleSpan.addEventListener('click', (ev) => {
					ev.stopPropagation();
					if (subDirs.length === 0) return;
					if (isExpanded) {
						expandedDirs.delete(keyWithSlash);
						expandedDirs.delete(key);
					} else {
						expandedDirs.add(keyWithSlash);
					}
					void refreshAll();
				});

				const fImg = document.createElement('img');
				fImg.src = isCurrent || isExpanded ? w31('folder-open') : w31('folder');
				fImg.width = 16;
				fImg.height = 16;
				fImg.alt = '';
				fImg.style.imageRendering = 'pixelated';

				const lbl = document.createElement('span');
				lbl.textContent = label;
				lbl.style.padding = '0 3px';
				if (isCurrent) {
					lbl.style.background = '#000080';
					lbl.style.color = '#ffffff';
				}

				row.append(toggleSpan, fImg, lbl);
				row.addEventListener('click', () => {
					currentWinDir = winDir;
					expandedDirs.add(keyWithSlash);
					selectedEntryName = null;
					void refreshAll();
				});
				row.addEventListener('dblclick', () => {
					if (subDirs.length > 0) {
						if (isExpanded) {
							expandedDirs.delete(keyWithSlash);
							expandedDirs.delete(key);
						} else {
							expandedDirs.add(keyWithSlash);
						}
					}
					currentWinDir = winDir;
					void refreshAll();
				});
				treePane.appendChild(row);

				if (isExpanded && depth < 4) {
					for (const sub of subDirs) {
						await renderTreeNode(sub.winPath, sub.name, depth + 1);
					}
				}
			};

			const refreshAll = async (): Promise<void> => {
				if (disposed) return;
				const displayDir = currentWinDir.endsWith('\\') ? currentWinDir : `${currentWinDir}\\`;
				pathCaption.textContent = `C:  ${displayDir}*.*`;
				mdiHeader.textContent = `${displayDir}*.*`;
				win.setTitle(`File Manager - [${displayDir}*.*]`);

				treePane.innerHTML = '';
				await renderTreeNode('C:\\', 'C:\\', 0);

				listPane.innerHTML = '';
				const entries = await readWinDir(currentWinDir);

				// Up-directory entry if not at root.
				const trimmedCur = currentWinDir.replace(/\\+$/, '');
				if (trimmedCur.toUpperCase() !== 'C:' && trimmedCur.includes('\\')) {
					const upRow = document.createElement('div');
					upRow.style.display = 'flex';
					upRow.style.alignItems = 'center';
					upRow.style.gap = '6px';
					upRow.style.padding = '2px 4px';
					upRow.style.cursor = 'pointer';
					const upImg = document.createElement('img');
					upImg.src = w31('folder');
					upImg.width = 16;
					upImg.height = 16;
					upImg.alt = '';
					upImg.style.imageRendering = 'pixelated';
					upRow.append(upImg, document.createTextNode('..'));
					upRow.addEventListener('dblclick', () => {
						const idx = trimmedCur.lastIndexOf('\\');
						currentWinDir = idx <= 2 ? 'C:\\' : trimmedCur.slice(0, idx);
						selectedEntryName = null;
						void refreshAll();
					});
					listPane.appendChild(upRow);
				}

				let totalBytes = 0;
				for (const entry of entries) {
					totalBytes += entry.size;
					const row = document.createElement('div');
					row.style.display = 'flex';
					row.style.alignItems = 'center';
					row.style.justifyContent = 'space-between';
					row.style.gap = '8px';
					row.style.padding = '2px 4px';
					row.style.cursor = 'pointer';
					if (selectedEntryName === entry.name) {
						row.style.background = '#000080';
						row.style.color = '#ffffff';
					}

					const left = document.createElement('span');
					left.style.display = 'inline-flex';
					left.style.alignItems = 'center';
					left.style.gap = '6px';
					const img = document.createElement('img');
					img.src = iconForFile(entry.name, entry.isDir);
					img.width = 16;
					img.height = 16;
					img.alt = '';
					img.style.imageRendering = 'pixelated';
					left.append(img, document.createTextNode(entry.name));

					const right = document.createElement('span');
					right.style.fontFamily = 'monospace';
					right.style.fontSize = '10px';
					right.textContent = entry.isDir ? '<DIR>' : `${entry.size.toLocaleString()} B`;

					row.append(left, right);
					row.addEventListener('click', () => {
						selectedEntryName = entry.name;
						statusLeft.textContent = `Selected: ${entry.name} (${entry.isDir ? 'Directory' : `${entry.size} bytes`})`;
						void refreshAll();
					});
					row.addEventListener('dblclick', () => openEntry(entry));
					listPane.appendChild(row);
				}

				if (!selectedEntryName) {
					statusLeft.textContent = `${entries.length} item(s)`;
				}
				statusRight.textContent = `Total ${entries.length} file(s) (${totalBytes.toLocaleString()} bytes)`;
			};

			void refreshAll();
			return () => {
				disposed = true;
			};
		},
	});
}

function openWin31Clock(sessionApi: DesktopAPI): DesktopWindow {
	return sessionApi.openWindow({
		title: 'Clock',
		appId: 'win31-clock',
		icon: getWindowsEraIcon('win31', 'clock'),
		width: 220,
		height: 240,
		minWidth: 180,
		minHeight: 190,
		render(win) {
			let digital = false;
			win.content.style.background = '#c0c0c0';
			win.content.style.display = 'flex';
			win.content.style.flexDirection = 'column';
			win.content.style.fontFamily = '"MS Sans Serif", "Tahoma", Arial, sans-serif';
			win.content.style.fontSize = '11px';

			const menu = document.createElement('div');
			menu.style.background = '#ffffff';
			menu.style.borderBottom = '1px solid #000000';
			menu.style.padding = '1px 4px';
			const modeBtn = document.createElement('button');
			modeBtn.type = 'button';
			modeBtn.textContent = 'Settings: Digital';
			modeBtn.style.border = 'none';
			modeBtn.style.background = 'transparent';
			modeBtn.style.cursor = 'pointer';
			modeBtn.style.fontFamily = 'inherit';
			modeBtn.style.fontSize = '11px';
			menu.appendChild(modeBtn);

			const faceWrap = document.createElement('div');
			faceWrap.style.flex = '1';
			faceWrap.style.display = 'flex';
			faceWrap.style.alignItems = 'center';
			faceWrap.style.justifyContent = 'center';
			faceWrap.style.background = '#c0c0c0';

			const canvas = document.createElement('canvas');
			canvas.width = 160;
			canvas.height = 160;
			const digitalEl = document.createElement('div');
			digitalEl.style.fontFamily = '"Courier New", monospace';
			digitalEl.style.fontSize = '24px';
			digitalEl.style.fontWeight = '700';
			digitalEl.style.color = '#000000';
			digitalEl.style.display = 'none';
			faceWrap.append(canvas, digitalEl);

			win.content.append(menu, faceWrap);

			modeBtn.addEventListener('click', () => {
				digital = !digital;
				modeBtn.textContent = digital ? 'Settings: Analog' : 'Settings: Digital';
				canvas.style.display = digital ? 'none' : 'block';
				digitalEl.style.display = digital ? 'block' : 'none';
				draw();
			});

			const draw = (): void => {
				const now = new Date();
				if (digital) {
					digitalEl.textContent = now.toLocaleTimeString();
					return;
				}
				const ctx = canvas.getContext('2d');
				if (!ctx) return;
				const cx = 80;
				const cy = 80;
				const r = 68;
				ctx.clearRect(0, 0, 160, 160);
				for (let i = 0; i < 60; i++) {
					const a = (i * Math.PI) / 30 - Math.PI / 2;
					const x = cx + Math.cos(a) * r;
					const y = cy + Math.sin(a) * r;
					ctx.fillStyle = i % 5 === 0 ? '#008080' : '#000000';
					const sz = i % 5 === 0 ? 4 : 2;
					ctx.fillRect(Math.round(x - sz / 2), Math.round(y - sz / 2), sz, sz);
				}
				const sec = now.getSeconds();
				const min = now.getMinutes() + sec / 60;
				const hr = (now.getHours() % 12) + min / 60;
				const drawHand = (angle: number, len: number, width: number, color: string): void => {
					ctx.strokeStyle = color;
					ctx.lineWidth = width;
					ctx.beginPath();
					ctx.moveTo(cx, cy);
					ctx.lineTo(cx + Math.cos(angle) * len, cy + Math.sin(angle) * len);
					ctx.stroke();
				};
				drawHand((hr * Math.PI) / 6 - Math.PI / 2, 38, 3, '#008080');
				drawHand((min * Math.PI) / 30 - Math.PI / 2, 54, 2, '#008080');
				drawHand((sec * Math.PI) / 30 - Math.PI / 2, 58, 1, '#000000');
			};
			draw();
			const timer = setInterval(draw, 1000);
			return () => clearInterval(timer);
		},
	});
}

function openWin31Calendar(sessionApi: DesktopAPI): DesktopWindow {
	return sessionApi.openWindow({
		title: 'Calendar - (Untitled)',
		appId: 'win31-calendar',
		icon: getWindowsEraIcon('win31', 'calendar'),
		width: 420,
		height: 360,
		minWidth: 320,
		minHeight: 260,
		render(win) {
			const now = new Date();
			win.content.style.background = '#ffffff';
			win.content.style.fontFamily = '"MS Sans Serif", "Tahoma", Arial, sans-serif';
			win.content.style.fontSize = '11px';
			win.content.style.display = 'flex';
			win.content.style.flexDirection = 'column';

			const header = document.createElement('div');
			header.style.background = '#c0c0c0';
			header.style.borderBottom = '1px solid #000000';
			header.style.padding = '4px 8px';
			header.style.fontWeight = '700';
			header.textContent = now.toDateString();

			const list = document.createElement('div');
			list.style.flex = '1';
			list.style.overflowY = 'auto';
			list.style.padding = '6px 8px';
			for (let hr = 8; hr <= 18; hr++) {
				const row = document.createElement('div');
				row.style.display = 'flex';
				row.style.alignItems = 'center';
				row.style.gap = '8px';
				row.style.borderBottom = '1px solid #e0e0e0';
				row.style.padding = '2px 0';
				const lbl = document.createElement('span');
				lbl.style.width = '56px';
				lbl.style.fontWeight = '700';
				lbl.textContent = `${hr > 12 ? hr - 12 : hr}:00 ${hr >= 12 ? 'PM' : 'AM'}`;
				const input = document.createElement('input');
				input.type = 'text';
				input.style.flex = '1';
				input.style.border = 'none';
				input.style.outline = 'none';
				input.style.fontFamily = 'inherit';
				input.style.fontSize = '11px';
				row.append(lbl, input);
				list.appendChild(row);
			}
			win.content.append(header, list);
		},
	});
}

function openWin31Cardfile(sessionApi: DesktopAPI): DesktopWindow {
	return sessionApi.openWindow({
		title: 'Cardfile - (Untitled)',
		appId: 'win31-cardfile',
		icon: getWindowsEraIcon('win31', 'cardfile'),
		width: 420,
		height: 310,
		minWidth: 320,
		minHeight: 230,
		render(win) {
			const cards: Array<{ title: string; body: string }> = [
				{
					title: 'Windows 3.1 Quick Notes',
					body: 'Double-click any Program Group icon in Program Manager to expand it.\nUse File Manager (WINFILE.EXE) to browse C:\\WINDOWS and launch programs.',
				},
			];
			let idx = 0;

			win.content.style.background = '#c0c0c0';
			win.content.style.fontFamily = '"MS Sans Serif", "Tahoma", Arial, sans-serif';
			win.content.style.fontSize = '11px';
			win.content.style.display = 'flex';
			win.content.style.flexDirection = 'column';

			const bar = document.createElement('div');
			bar.style.display = 'flex';
			bar.style.alignItems = 'center';
			bar.style.gap = '6px';
			bar.style.padding = '3px 6px';
			bar.style.background = '#ffffff';
			bar.style.borderBottom = '1px solid #000000';

			const prevBtn = document.createElement('button');
			prevBtn.type = 'button';
			prevBtn.textContent = '< Prev';
			const nextBtn = document.createElement('button');
			nextBtn.type = 'button';
			nextBtn.textContent = 'Next >';
			const addBtn = document.createElement('button');
			addBtn.type = 'button';
			addBtn.textContent = 'Add Card';
			const countLbl = document.createElement('span');
			countLbl.style.marginLeft = 'auto';
			bar.append(prevBtn, nextBtn, addBtn, countLbl);

			const cardBox = document.createElement('div');
			cardBox.style.margin = '12px';
			cardBox.style.flex = '1';
			cardBox.style.background = '#ffffff';
			cardBox.style.border = '1px solid #000000';
			cardBox.style.boxShadow = '3px 3px 0 #808080';
			cardBox.style.display = 'flex';
			cardBox.style.flexDirection = 'column';

			const titleInput = document.createElement('input');
			titleInput.type = 'text';
			titleInput.style.border = 'none';
			titleInput.style.borderBottom = '2px double #000000';
			titleInput.style.padding = '4px 8px';
			titleInput.style.fontWeight = '700';
			titleInput.style.fontFamily = 'inherit';
			titleInput.style.fontSize = '11px';

			const bodyInput = document.createElement('textarea');
			bodyInput.style.flex = '1';
			bodyInput.style.border = 'none';
			bodyInput.style.resize = 'none';
			bodyInput.style.padding = '8px';
			bodyInput.style.fontFamily = 'inherit';
			bodyInput.style.fontSize = '11px';
			bodyInput.style.outline = 'none';

			cardBox.append(titleInput, bodyInput);
			win.content.append(bar, cardBox);

			const renderCard = (): void => {
				const c = cards[idx];
				titleInput.value = c.title;
				bodyInput.value = c.body;
				countLbl.textContent = `Card ${idx + 1} of ${cards.length}`;
			};
			titleInput.addEventListener('input', () => {
				cards[idx].title = titleInput.value;
			});
			bodyInput.addEventListener('input', () => {
				cards[idx].body = bodyInput.value;
			});
			prevBtn.addEventListener('click', () => {
				idx = (idx - 1 + cards.length) % cards.length;
				renderCard();
			});
			nextBtn.addEventListener('click', () => {
				idx = (idx + 1) % cards.length;
				renderCard();
			});
			addBtn.addEventListener('click', () => {
				cards.push({ title: `Card ${cards.length + 1}`, body: '' });
				idx = cards.length - 1;
				renderCard();
			});
			renderCard();
		},
	});
}

export function openRealProgmanDesktop(
	api: DesktopAPI,
	edition: RealProgmanDesktopEdition,
	icon: string,
): DesktopWindow {
	const cfg = REAL_PROGMAN_DESKTOP_CONFIGS[edition];
	const profile = cfg.compatProfile;
	const editionOsId = edition === 'win101' ? 'win1' : edition === 'win20' ? 'win2' : edition;
	const w31 = (role: WindowsEraIconRole): string => getWindowsEraIcon('win31', role);
	return api.openWindow({
		title: cfg.title,
		appId: `${edition}-desktop`,
		icon,
		width: 1024,
		height: 680,
		minWidth: 640,
		minHeight: 440,
		render(win) {
			win.content.style.padding = '0';
			win.content.style.overflow = 'hidden';
			win.content.style.position = 'relative';

			const stage = document.createElement('div');
			stage.style.position = 'relative';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.overflow = 'hidden';
			stage.style.backgroundColor = cfg.desktopColor;
			stage.style.backgroundImage = cfg.desktopPattern;
			stage.style.fontFamily = '"MS Sans Serif", "Tahoma", Arial, sans-serif';
			stage.style.fontSize = '11px';
			stage.style.userSelect = 'none';
			win.content.appendChild(stage);

			const sessionHost = createInSessionDesktopApi(api, stage, 'win31', { bottomInsetPx: 0 });
			const sessionApi = sessionHost.api;

			let disposed = false;
			const abortController = new AbortController();
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			let processHandle: LiveWin32ProcessHandle | null = null;
			let activeNtKernel: NtKernel | null = null;

			const activeGroups: ProgmanGroupDef[] = [...cfg.groups];
			const groupGrids = new Map<string, HTMLDivElement>();
			const groupItemKeys = new Map<string, Set<string>>();

			const focusGroupByFile = (grpFile: string): void => {
				const found = activeGroups.find((g) => g.grpFile.toUpperCase() === grpFile.toUpperCase());
				if (found) focusGroupWindow(found.id);
			};

			const launchWin31Command = (command: string): void => {
				if (disposed) return;
				const cmdLower = command.trim().toLowerCase();
				if (cmdLower === 'winfile' || cmdLower === 'winfile.exe') {
					openWin31FileManager(sessionApi, () => activeNtKernel, cfg.windowsDir, launchWin31Command, focusGroupByFile);
					return;
				}
				if (cmdLower === 'clock' || cmdLower === 'clock.exe') {
					openWin31Clock(sessionApi);
					return;
				}
				if (cmdLower === 'calendar' || cmdLower === 'calendar.exe') {
					openWin31Calendar(sessionApi);
					return;
				}
				if (cmdLower === 'cardfile' || cmdLower === 'cardfile.exe') {
					openWin31Cardfile(sessionApi);
					return;
				}
				if (cmdLower === 'supermium' || cmdLower === 'supermium.exe' || cmdLower === 'chrome' || cmdLower === 'chrome.exe') {
					withWin32SessionDesktopApi(sessionApi, 'win31', () => {
						openSupermiumWin32App(sessionApi);
					});
					return;
				}
				if (cmdLower === 'catalog' || cmdLower === 'catalog.exe') {
					withWin32SessionDesktopApi(sessionApi, 'win31', () => {
						openPortableAppCatalog(sessionApi, { compatProfile: profile, preferredOsId: editionOsId });
					});
					return;
				}
				withWin32SessionDesktopApi(sessionApi, 'win31', () => {
					withWin32CompatProfile(profile, () => {
						handleWin32ShellExecute(
							sessionApi,
							{ verb: 'open', file: command, parameters: '', directory: cfg.windowsDir, showCmd: 1 },
							profile,
						);
					});
				});
			};

			const launchProgmanItem = (item: ProgmanAppItem): void => {
				if (disposed) return;
				if (item.win31Applet === 'winfile') {
					openWin31FileManager(
						sessionApi,
						() => activeNtKernel,
						item.folderPath ?? cfg.windowsDir,
						launchWin31Command,
						focusGroupByFile,
					);
					return;
				}
				if (item.win31Applet === 'clock') {
					openWin31Clock(sessionApi);
					return;
				}
				if (item.win31Applet === 'calendar') {
					openWin31Calendar(sessionApi);
					return;
				}
				if (item.win31Applet === 'cardfile') {
					openWin31Cardfile(sessionApi);
					return;
				}
				if (item.win31Applet === 'supermium') {
					withWin32SessionDesktopApi(sessionApi, 'win31', () => {
						openSupermiumWin32App(sessionApi);
					});
					return;
				}
				if (item.win31Applet === 'catalog') {
					withWin32SessionDesktopApi(sessionApi, 'win31', () => {
						openPortableAppCatalog(sessionApi, { compatProfile: profile, preferredOsId: editionOsId });
					});
					return;
				}
				if (item.portableAppId) {
					withWin32SessionDesktopApi(sessionApi, 'win31', () => {
						openPortableVapp(sessionApi, item.portableAppId!, {
							osId: item.portableOsId ?? editionOsId,
							versionId: item.portableVersionId,
							compatProfile: profile,
							title: item.label,
							icon: item.icon,
						});
					});
					return;
				}
				launchWin31Command(item.command);
			};

			// Classic Win3.x Program Manager framed window (draggable + resizable inside desktop).
			const pmFrame = document.createElement('div');
			pmFrame.style.position = 'absolute';
			pmFrame.style.left = '48px';
			pmFrame.style.top = '32px';
			pmFrame.style.width = '760px';
			pmFrame.style.height = '510px';
			pmFrame.style.minWidth = '380px';
			pmFrame.style.minHeight = '280px';
			pmFrame.style.display = 'flex';
			pmFrame.style.flexDirection = 'column';
			pmFrame.style.background = '#c0c0c0';
			pmFrame.style.border = '1px solid #000000';
			pmFrame.style.boxShadow =
				'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080, inset 2px 2px 0 #dfdfdf, inset -2px -2px 0 #808080, 2px 2px 0 rgba(0,0,0,0.35)';
			pmFrame.style.padding = '3px';
			pmFrame.style.boxSizing = 'border-box';
			pmFrame.style.zIndex = '10';
			pmFrame.addEventListener('pointerdown', () => sessionHost.bringToFront(pmFrame));

			let pmMaximized = false;
			let pmSavedRect = { left: 48, top: 32, width: 760, height: 510 };

			const pmTitleBar = document.createElement('div');
			pmTitleBar.style.display = 'flex';
			pmTitleBar.style.alignItems = 'center';
			pmTitleBar.style.height = '20px';
			pmTitleBar.style.background = '#000080';
			pmTitleBar.style.color = '#ffffff';
			pmTitleBar.style.fontWeight = '700';
			pmTitleBar.style.fontSize = '12px';
			pmTitleBar.style.borderBottom = '1px solid #000000';
			pmTitleBar.style.cursor = 'move';
			pmTitleBar.style.flexShrink = '0';

			const makeWin3Button = (glyph: string, titleText: string): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.title = titleText;
				btn.textContent = glyph;
				btn.style.width = '20px';
				btn.style.height = '19px';
				btn.style.padding = '0';
				btn.style.margin = '0';
				btn.style.border = '1px solid #000000';
				btn.style.borderTop = 'none';
				btn.style.borderBottom = 'none';
				btn.style.background = '#c0c0c0';
				btn.style.color = '#000000';
				btn.style.fontSize = '10px';
				btn.style.lineHeight = '1';
				btn.style.fontWeight = '700';
				btn.style.cursor = 'pointer';
				btn.style.boxShadow = 'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080';
				btn.style.flexShrink = '0';
				return btn;
			};

			const sysMenuBtn = makeWin3Button('\u2015', 'System Menu');
			sysMenuBtn.style.borderLeft = 'none';

			const pmTitleText = document.createElement('div');
			pmTitleText.textContent = 'Program Manager';
			pmTitleText.style.flex = '1';
			pmTitleText.style.textAlign = 'center';
			pmTitleText.style.overflow = 'hidden';
			pmTitleText.style.textOverflow = 'ellipsis';
			pmTitleText.style.whiteSpace = 'nowrap';
			pmTitleText.style.padding = '0 6px';

			const minBtn = makeWin3Button('\u25bc', 'Minimize');
			const maxBtn = makeWin3Button('\u25b2', 'Maximize');
			maxBtn.style.borderRight = 'none';

			pmTitleBar.append(sysMenuBtn, pmTitleText, minBtn, maxBtn);

			const toggleMaximize = (): void => {
				if (!pmMaximized) {
					pmSavedRect = {
						left: pmFrame.offsetLeft,
						top: pmFrame.offsetTop,
						width: pmFrame.offsetWidth,
						height: pmFrame.offsetHeight,
					};
					pmFrame.style.left = '0px';
					pmFrame.style.top = '0px';
					pmFrame.style.width = '100%';
					pmFrame.style.height = '100%';
					pmMaximized = true;
					maxBtn.textContent = '\u25c6';
				} else {
					pmFrame.style.left = `${pmSavedRect.left}px`;
					pmFrame.style.top = `${pmSavedRect.top}px`;
					pmFrame.style.width = `${pmSavedRect.width}px`;
					pmFrame.style.height = `${pmSavedRect.height}px`;
					pmMaximized = false;
					maxBtn.textContent = '\u25b2';
				}
			};
			maxBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				toggleMaximize();
			});
			pmTitleBar.addEventListener('dblclick', () => toggleMaximize());

			// Dragging Program Manager window with authentic Win3.1 outline floating over the vibeOS desktop.
			pmTitleBar.addEventListener('pointerdown', (ev) => {
				if ((ev.target as HTMLElement)?.tagName === 'BUTTON' || pmMaximized) return;
				ev.preventDefault();
				const startX = ev.clientX;
				const startY = ev.clientY;
				const origLeft = pmFrame.offsetLeft;
				const origTop = pmFrame.offsetTop;
				const maxLeft = Math.max(0, stage.clientWidth - 120);
				const maxTop = Math.max(0, stage.clientHeight - 60);
				const startRect = pmFrame.getBoundingClientRect();
				let outlineEl: HTMLDivElement | null = null;
				let pendingLeft = origLeft;
				let pendingTop = origTop;
				let didMove = false;
				let moveRaf = 0;
				const flushMove = (): void => {
					moveRaf = 0;
					if (!outlineEl) {
						outlineEl = createClassicFloatingDragOutline(startRect);
					}
					if (outlineEl) {
						outlineEl.style.left = `${Math.round(startRect.left + (pendingLeft - origLeft))}px`;
						outlineEl.style.top = `${Math.round(startRect.top + (pendingTop - origTop))}px`;
					}
				};
				const onMove = (moveEv: PointerEvent): void => {
					pendingLeft = Math.max(0, Math.min(maxLeft, origLeft + (moveEv.clientX - startX)));
					pendingTop = Math.max(0, Math.min(maxTop, origTop + (moveEv.clientY - startY)));
					didMove = true;
					if (!moveRaf) moveRaf = requestAnimationFrame(flushMove);
				};
				const onUp = (): void => {
					if (moveRaf) {
						cancelAnimationFrame(moveRaf);
						moveRaf = 0;
					}
					if (outlineEl) {
						outlineEl.remove();
						outlineEl = null;
					}
					if (didMove) {
						pmFrame.style.left = `${pendingLeft}px`;
						pmFrame.style.top = `${pendingTop}px`;
					}
					window.removeEventListener('pointermove', onMove);
					window.removeEventListener('pointerup', onUp);
					window.removeEventListener('pointercancel', onUp);
					window.removeEventListener('blur', onUp);
				};
				window.addEventListener('pointermove', onMove);
				window.addEventListener('pointerup', onUp);
				window.addEventListener('pointercancel', onUp);
				window.addEventListener('blur', onUp);
			});

			// Resize grip at bottom-right of Program Manager window.
			const resizeGrip = document.createElement('div');
			resizeGrip.style.position = 'absolute';
			resizeGrip.style.right = '0';
			resizeGrip.style.bottom = '0';
			resizeGrip.style.width = '12px';
			resizeGrip.style.height = '12px';
			resizeGrip.style.cursor = 'nwse-resize';
			resizeGrip.style.zIndex = '40';
			resizeGrip.addEventListener('pointerdown', (ev) => {
				if (pmMaximized) return;
				ev.preventDefault();
				ev.stopPropagation();
				const startX = ev.clientX;
				const startY = ev.clientY;
				const origW = pmFrame.offsetWidth;
				const origH = pmFrame.offsetHeight;
				const maxW = stage.clientWidth - pmFrame.offsetLeft;
				const maxH = stage.clientHeight - pmFrame.offsetTop;
				let pendingW = origW;
				let pendingH = origH;
				let resizeRaf = 0;
				const flushResize = (): void => {
					resizeRaf = 0;
					pmFrame.style.width = `${pendingW}px`;
					pmFrame.style.height = `${pendingH}px`;
				};
				const onMove = (moveEv: PointerEvent): void => {
					pendingW = Math.max(380, Math.min(maxW, origW + (moveEv.clientX - startX)));
					pendingH = Math.max(280, Math.min(maxH, origH + (moveEv.clientY - startY)));
					if (!resizeRaf) resizeRaf = requestAnimationFrame(flushResize);
				};
				const onUp = (): void => {
					if (resizeRaf) {
						cancelAnimationFrame(resizeRaf);
						flushResize();
					}
					window.removeEventListener('pointermove', onMove);
					window.removeEventListener('pointerup', onUp);
				};
				window.addEventListener('pointermove', onMove);
				window.addEventListener('pointerup', onUp);
			});

			// Classic Win3.x Menu Bar (File, Options, Window, Help).
			const menuBar = document.createElement('div');
			menuBar.style.display = 'flex';
			menuBar.style.alignItems = 'center';
			menuBar.style.height = '20px';
			menuBar.style.background = '#ffffff';
			menuBar.style.color = '#000000';
			menuBar.style.borderBottom = '1px solid #000000';
			menuBar.style.padding = '0 4px';
			menuBar.style.gap = '2px';
			menuBar.style.position = 'relative';
			menuBar.style.flexShrink = '0';

			let activeDropdown: HTMLElement | null = null;
			const closeDropdown = (): void => {
				if (activeDropdown) {
					activeDropdown.remove();
					activeDropdown = null;
				}
			};
			stage.addEventListener('pointerdown', (ev) => {
				if (activeDropdown && !activeDropdown.contains(ev.target as Node) && !menuBar.contains(ev.target as Node)) {
					closeDropdown();
				}
			});

			// MDI Workspace inside Program Manager.
			const mdiClient = document.createElement('div');
			mdiClient.style.position = 'relative';
			mdiClient.style.flex = '1';
			mdiClient.style.background = '#c0c0c0';
			mdiClient.style.overflow = 'hidden';

			const groupWindows = new Map<string, HTMLElement>();
			const groupMinButtons = new Map<string, HTMLButtonElement>();
			let mdiTopZ = 20;

			const focusGroupWindow = (groupId: string): void => {
				const el = groupWindows.get(groupId);
				if (!el) return;
				el.style.display = 'flex';
				el.style.zIndex = String(++mdiTopZ);
				const minGrpBtn = groupMinButtons.get(groupId);
				if (minGrpBtn) minGrpBtn.style.display = 'none';
				for (const [id, winEl] of groupWindows) {
					const tb = winEl.querySelector<HTMLElement>('.pm-mdi-titlebar');
					if (tb) {
						tb.style.background = id === groupId ? '#000080' : '#ffffff';
						tb.style.color = id === groupId ? '#ffffff' : '#000000';
					}
				}
			};

			const minimizeGroupWindow = (groupId: string): void => {
				const el = groupWindows.get(groupId);
				if (el) el.style.display = 'none';
				const minGrpBtn = groupMinButtons.get(groupId);
				if (minGrpBtn) minGrpBtn.style.display = 'flex';
			};

			const cascadeGroups = (): void => {
				let idx = 0;
				for (const group of cfg.groups) {
					const el = groupWindows.get(group.id);
					if (!el || el.style.display === 'none') continue;
					el.style.left = `${14 + idx * 24}px`;
					el.style.top = `${12 + idx * 24}px`;
					el.style.width = '560px';
					el.style.height = '290px';
					el.style.zIndex = String(++mdiTopZ);
					idx++;
				}
			};

			const tileGroups = (): void => {
				const visible = cfg.groups
					.map((g) => groupWindows.get(g.id))
					.filter((el): el is HTMLElement => Boolean(el && el.style.display !== 'none'));
				if (visible.length === 0) return;
				const cols = visible.length > 2 ? 2 : visible.length;
				const rows = Math.ceil(visible.length / cols);
				const availW = Math.max(240, mdiClient.clientWidth - 16);
				const availH = Math.max(160, mdiClient.clientHeight - 84);
				const cellW = Math.floor(availW / cols);
				const cellH = Math.floor(availH / rows);
				visible.forEach((el, i) => {
					const col = i % cols;
					const row = Math.floor(i / cols);
					el.style.left = `${8 + col * cellW}px`;
					el.style.top = `${8 + row * cellH}px`;
					el.style.width = `${Math.max(180, cellW - 6)}px`;
					el.style.height = `${Math.max(120, cellH - 6)}px`;
				});
			};

			// Minimized Program Group icons along the bottom of the MDI workspace.
			const groupStrip = document.createElement('div');
			groupStrip.style.position = 'absolute';
			groupStrip.style.left = '12px';
			groupStrip.style.right = '12px';
			groupStrip.style.bottom = '10px';
			groupStrip.style.display = 'flex';
			groupStrip.style.flexWrap = 'wrap';
			groupStrip.style.gap = '18px';
			groupStrip.style.pointerEvents = 'none';
			groupStrip.style.zIndex = '5';

			const appendTileToGroup = (groupId: string, iconGrid: HTMLDivElement, item: ProgmanAppItem): void => {
				let seen = groupItemKeys.get(groupId);
				if (!seen) {
					seen = new Set<string>();
					groupItemKeys.set(groupId, seen);
				}
				const normBaseCmd = item.command.trim().toLowerCase().replace(/\.exe$/i, '');
				const normLabel = item.label.trim().toLowerCase();
				const dedupeKeys = [
					`cmd:${normBaseCmd}::${item.portableVersionId ?? ''}`,
					`lbl:${normLabel}`,
				];
				if (item.portableAppId) {
					dedupeKeys.push(`app:${item.portableAppId.toLowerCase()}::${item.portableVersionId ?? ''}`);
					// Prevent generic single-version portable entries from duplicating static exe shortcuts (e.g. sol.exe vs sol)
					if (!item.portableVersionId || item.portableAppId.toLowerCase() !== 'blender') {
						dedupeKeys.push(`appbase:${item.portableAppId.toLowerCase()}`);
					}
				} else {
					dedupeKeys.push(`appbase:${normBaseCmd}`);
				}
				if (dedupeKeys.some((k) => seen!.has(k))) return;
				for (const k of dedupeKeys) seen.add(k);

				const tile = document.createElement('button');
				tile.type = 'button';
				tile.style.display = 'flex';
				tile.style.flexDirection = 'column';
				tile.style.alignItems = 'center';
				tile.style.gap = '4px';
				tile.style.padding = '4px 2px';
				tile.style.background = 'transparent';
				tile.style.border = '1px solid transparent';
				tile.style.cursor = 'pointer';
				tile.style.color = '#000000';
				tile.style.fontFamily = 'inherit';
				tile.style.fontSize = '11px';

				const img = document.createElement('img');
				img.src = item.icon;
				img.width = 32;
				img.height = 32;
				img.alt = '';
				img.style.imageRendering = 'pixelated';
				img.draggable = false;
				img.decoding = 'async';

				const lbl = document.createElement('span');
				lbl.textContent = item.label;
				lbl.style.textAlign = 'center';
				lbl.style.lineHeight = '1.15';
				lbl.style.wordBreak = 'break-word';
				lbl.style.padding = '0 2px';

				tile.append(img, lbl);
				if (item.portableAppId) {
					tile.addEventListener(
						'pointerenter',
						() => {
							void prefetchAppRuntimeBundle(item.portableAppId!, {
								osId: item.portableOsId ?? 'win31',
								versionId: item.portableVersionId,
								compatProfile: profile,
							});
						},
						{ passive: true },
					);
				}
				tile.addEventListener('click', () => {
					for (const sibling of iconGrid.querySelectorAll<HTMLElement>('.pm-icon-selected')) {
						sibling.classList.remove('pm-icon-selected');
						const sLbl = sibling.querySelector('span');
						if (sLbl) {
							sLbl.style.background = 'transparent';
							sLbl.style.color = '#000000';
						}
					}
					tile.classList.add('pm-icon-selected');
					lbl.style.background = '#000080';
					lbl.style.color = '#ffffff';
				});
				tile.addEventListener('dblclick', () => launchProgmanItem(item));
				iconGrid.append(tile);
			};

			// Create MDI child window and minimized strip button for a Program Group.
			const mountProgramGroup = (group: ProgmanGroupDef, groupIdx: number): void => {
				const mdiWin = document.createElement('div');
				mdiWin.style.position = 'absolute';
				mdiWin.style.left = `${12 + (groupIdx % 8) * 24}px`;
				mdiWin.style.top = `${10 + (groupIdx % 6) * 22}px`;
				mdiWin.style.width = '580px';
				mdiWin.style.height = '290px';
				mdiWin.style.display = group.openByDefault ? 'flex' : 'none';
				mdiWin.style.flexDirection = 'column';
				mdiWin.style.background = '#c0c0c0';
				mdiWin.style.border = '1px solid #000000';
				mdiWin.style.boxShadow = 'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080';
				mdiWin.style.padding = '2px';
				mdiWin.style.boxSizing = 'border-box';
				mdiWin.style.zIndex = String(++mdiTopZ);

				let mdiMaximized = false;
				let mdiSaved = { left: 12 + (groupIdx % 8) * 24, top: 10 + (groupIdx % 6) * 22, width: 580, height: 290 };

				const mdiTitle = document.createElement('div');
				mdiTitle.className = 'pm-mdi-titlebar';
				mdiTitle.style.display = 'flex';
				mdiTitle.style.alignItems = 'center';
				mdiTitle.style.height = '18px';
				mdiTitle.style.background = group.openByDefault ? '#000080' : '#ffffff';
				mdiTitle.style.color = group.openByDefault ? '#ffffff' : '#000000';
				mdiTitle.style.fontWeight = '700';
				mdiTitle.style.fontSize = '11px';
				mdiTitle.style.borderBottom = '1px solid #000000';
				mdiTitle.style.cursor = 'move';
				mdiTitle.style.flexShrink = '0';

				const mdiSys = makeWin3Button('\u2015', 'Group Menu');
				mdiSys.style.width = '18px';
				mdiSys.style.height = '17px';
				mdiSys.style.borderLeft = 'none';
				mdiSys.addEventListener('click', (ev) => {
					ev.stopPropagation();
					minimizeGroupWindow(group.id);
				});

				const mdiTitleLabel = document.createElement('div');
				mdiTitleLabel.textContent = group.title;
				mdiTitleLabel.style.flex = '1';
				mdiTitleLabel.style.textAlign = 'center';

				const mdiMin = makeWin3Button('\u25bc', 'Minimize Group');
				mdiMin.style.width = '18px';
				mdiMin.style.height = '17px';
				mdiMin.addEventListener('click', (ev) => {
					ev.stopPropagation();
					minimizeGroupWindow(group.id);
				});

				const mdiMax = makeWin3Button('\u25b2', 'Maximize Group');
				mdiMax.style.width = '18px';
				mdiMax.style.height = '17px';
				mdiMax.style.borderRight = 'none';
				const toggleMdiMax = (): void => {
					if (!mdiMaximized) {
						mdiSaved = {
							left: mdiWin.offsetLeft,
							top: mdiWin.offsetTop,
							width: mdiWin.offsetWidth,
							height: mdiWin.offsetHeight,
						};
						mdiWin.style.left = '0px';
						mdiWin.style.top = '0px';
						mdiWin.style.width = '100%';
						mdiWin.style.height = '100%';
						mdiMaximized = true;
						mdiMax.textContent = '\u25c6';
					} else {
						mdiWin.style.left = `${mdiSaved.left}px`;
						mdiWin.style.top = `${mdiSaved.top}px`;
						mdiWin.style.width = `${mdiSaved.width}px`;
						mdiWin.style.height = `${mdiSaved.height}px`;
						mdiMaximized = false;
						mdiMax.textContent = '\u25b2';
					}
				};
				mdiMax.addEventListener('click', (ev) => {
					ev.stopPropagation();
					toggleMdiMax();
				});
				mdiTitle.addEventListener('dblclick', (ev) => {
					if ((ev.target as HTMLElement)?.tagName === 'BUTTON') return;
					toggleMdiMax();
				});

				mdiTitle.append(mdiSys, mdiTitleLabel, mdiMin, mdiMax);

				mdiWin.addEventListener('pointerdown', () => focusGroupWindow(group.id));
				mdiTitle.addEventListener('pointerdown', (ev) => {
					if ((ev.target as HTMLElement)?.tagName === 'BUTTON' || mdiMaximized) return;
					ev.preventDefault();
					focusGroupWindow(group.id);
					const sx = ev.clientX;
					const sy = ev.clientY;
					const ol = mdiWin.offsetLeft;
					const ot = mdiWin.offsetTop;
					const maxL = mdiClient.clientWidth - 80;
					const maxT = mdiClient.clientHeight - 40;
					let pendingL = ol;
					let pendingT = ot;
					let moveRaf = 0;
					const flushMove = (): void => {
						moveRaf = 0;
						mdiWin.style.left = `${pendingL}px`;
						mdiWin.style.top = `${pendingT}px`;
					};
					const onMove = (me: PointerEvent): void => {
						pendingL = Math.max(0, Math.min(maxL, ol + (me.clientX - sx)));
						pendingT = Math.max(0, Math.min(maxT, ot + (me.clientY - sy)));
						if (!moveRaf) moveRaf = requestAnimationFrame(flushMove);
					};
					const onUp = (): void => {
						if (moveRaf) {
							cancelAnimationFrame(moveRaf);
							flushMove();
						}
						window.removeEventListener('pointermove', onMove);
						window.removeEventListener('pointerup', onUp);
					};
					window.addEventListener('pointermove', onMove);
					window.addEventListener('pointerup', onUp);
				});

				const iconGrid = document.createElement('div');
				iconGrid.style.flex = '1';
				iconGrid.style.background = '#ffffff';
				iconGrid.style.padding = '12px';
				iconGrid.style.display = 'grid';
				iconGrid.style.gridTemplateColumns = 'repeat(auto-fill, minmax(84px, 1fr))';
				iconGrid.style.alignContent = 'start';
				iconGrid.style.gap = '10px 6px';
				iconGrid.style.overflowY = 'auto';

				for (const item of group.items) {
					appendTileToGroup(group.id, iconGrid, item);
				}
				groupGrids.set(group.id, iconGrid);

				const mdiGrip = document.createElement('div');
				mdiGrip.style.position = 'absolute';
				mdiGrip.style.right = '0';
				mdiGrip.style.bottom = '0';
				mdiGrip.style.width = '10px';
				mdiGrip.style.height = '10px';
				mdiGrip.style.cursor = 'nwse-resize';
				mdiGrip.addEventListener('pointerdown', (ev) => {
					if (mdiMaximized) return;
					ev.preventDefault();
					ev.stopPropagation();
					const sx = ev.clientX;
					const sy = ev.clientY;
					const ow = mdiWin.offsetWidth;
					const oh = mdiWin.offsetHeight;
					const maxW = mdiClient.clientWidth - mdiWin.offsetLeft;
					const maxH = mdiClient.clientHeight - mdiWin.offsetTop;
					let pendingW = ow;
					let pendingH = oh;
					let resizeRaf = 0;
					const flushResize = (): void => {
						resizeRaf = 0;
						mdiWin.style.width = `${pendingW}px`;
						mdiWin.style.height = `${pendingH}px`;
					};
					const onMove = (me: PointerEvent): void => {
						pendingW = Math.max(200, Math.min(maxW, ow + (me.clientX - sx)));
						pendingH = Math.max(120, Math.min(maxH, oh + (me.clientY - sy)));
						if (!resizeRaf) resizeRaf = requestAnimationFrame(flushResize);
					};
					const onUp = (): void => {
						if (resizeRaf) {
							cancelAnimationFrame(resizeRaf);
							flushResize();
						}
						window.removeEventListener('pointermove', onMove);
						window.removeEventListener('pointerup', onUp);
					};
					window.addEventListener('pointermove', onMove);
					window.addEventListener('pointerup', onUp);
				});

				mdiWin.append(mdiTitle, iconGrid, mdiGrip);
				mdiClient.append(mdiWin);
				groupWindows.set(group.id, mdiWin);

				const grpBtn = document.createElement('button');
				grpBtn.type = 'button';
				grpBtn.style.pointerEvents = 'auto';
				grpBtn.style.display = group.openByDefault ? 'none' : 'flex';
				grpBtn.style.flexDirection = 'column';
				grpBtn.style.alignItems = 'center';
				grpBtn.style.gap = '3px';
				grpBtn.style.width = '76px';
				grpBtn.style.padding = '3px';
				grpBtn.style.background = 'transparent';
				grpBtn.style.border = 'none';
				grpBtn.style.cursor = 'pointer';
				grpBtn.style.color = '#000000';
				grpBtn.style.fontFamily = 'inherit';
				grpBtn.style.fontSize = '11px';

				const grpIcon = document.createElement('img');
				grpIcon.src = w31('progman-group');
				grpIcon.width = 32;
				grpIcon.height = 32;
				grpIcon.alt = '';
				grpIcon.style.imageRendering = 'pixelated';
				grpIcon.draggable = false;

				const grpLbl = document.createElement('span');
				grpLbl.textContent = group.title;
				grpLbl.style.background = '#c0c0c0';
				grpLbl.style.padding = '0 3px';

				grpBtn.append(grpIcon, grpLbl);
				grpBtn.addEventListener('dblclick', () => focusGroupWindow(group.id));
				grpBtn.addEventListener('click', () => focusGroupWindow(group.id));
				groupMinButtons.set(group.id, grpBtn);
				groupStrip.append(grpBtn);
			};

			cfg.groups.forEach((group, groupIdx) => mountProgramGroup(group, groupIdx));
			mdiClient.append(groupStrip);

			// Populate Program Manager groups with the full live Portable App Catalog across unified categories.
			void getPortableStartMenuTree()
				.then((tree) => {
					if (disposed) return;
					const iconForItem = (it: PortableStartMenuItem): string => {
						const role = inferWindowsEraIconRoleForExe(it.entrypoint || it.appId);
						if (role !== 'executable') return w31(role);
						const c = (it.category || '').toLowerCase();
						if (c.includes('game')) return w31('games');
						if (c.includes('internet') || c.includes('web') || c.includes('browser')) return w31('browser');
						if (c.includes('media') || c.includes('audio') || c.includes('video')) return w31('media');
						if (c.includes('graphic') || c.includes('paint') || c.includes('3d')) return w31('paint');
						if (c.includes('system') || c.includes('util') || c.includes('benchmark')) return w31('system-tools');
						if (c.includes('office') || c.includes('doc') || c.includes('editor')) return w31('write');
						return w31('executable');
					};
					const toProgmanItem = (it: PortableStartMenuItem): ProgmanAppItem => ({
						label: it.displayName,
						command: it.launchCommand ?? (it.entrypoint || it.appId),
						icon: iconForItem(it),
						portableAppId: it.launchCommand ? undefined : it.appId,
						portableOsId: it.launchCommand ? undefined : it.osId,
						portableVersionId: it.launchCommand ? undefined : it.versionId,
					});

					const folderToGroupId: Readonly<Record<string, string>> = {
						games: 'games',
						accessories: 'accessories',
						applications: 'applications',
						'system tools': 'main',
					};

					for (const folder of tree.folders) {
						const targetGroupId = folderToGroupId[folder.name.trim().toLowerCase()];
						if (!targetGroupId) continue;
						const grid = groupGrids.get(targetGroupId);
						if (!grid) continue;
						for (const it of folder.items) {
							appendTileToGroup(targetGroupId, grid, toProgmanItem(it));
						}
					}
				})
				.catch(() => {
					// Static universal groups remain available when offline.
				});

			// Wire classic menu bar dropdowns.
			const showDropdown = (anchor: HTMLElement, entries: Array<{ label: string; action: () => void }>): void => {
				closeDropdown();
				const dd = document.createElement('div');
				dd.style.position = 'absolute';
				dd.style.left = `${anchor.offsetLeft}px`;
				dd.style.top = '20px';
				dd.style.minWidth = '150px';
				dd.style.background = '#ffffff';
				dd.style.border = '1px solid #000000';
				dd.style.boxShadow = '2px 2px 0 rgba(0,0,0,0.35)';
				dd.style.zIndex = '999';
				dd.style.padding = '2px 0';
				for (const entry of entries) {
					const itemBtn = document.createElement('button');
					itemBtn.type = 'button';
					itemBtn.textContent = entry.label;
					itemBtn.style.display = 'block';
					itemBtn.style.width = '100%';
					itemBtn.style.textAlign = 'left';
					itemBtn.style.padding = '3px 12px';
					itemBtn.style.border = 'none';
					itemBtn.style.background = 'transparent';
					itemBtn.style.color = '#000000';
					itemBtn.style.cursor = 'pointer';
					itemBtn.style.fontFamily = 'inherit';
					itemBtn.style.fontSize = '11px';
					itemBtn.addEventListener('mouseenter', () => {
						itemBtn.style.background = '#000080';
						itemBtn.style.color = '#ffffff';
					});
					itemBtn.addEventListener('mouseleave', () => {
						itemBtn.style.background = 'transparent';
						itemBtn.style.color = '#000000';
					});
					itemBtn.addEventListener('click', () => {
						closeDropdown();
						entry.action();
					});
					dd.append(itemBtn);
				}
				menuBar.append(dd);
				activeDropdown = dd;
			};

			const addMenuButton = (label: string, getEntries: () => Array<{ label: string; action: () => void }>): void => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.textContent = label;
				btn.style.padding = '1px 6px';
				btn.style.border = 'none';
				btn.style.background = 'transparent';
				btn.style.color = '#000000';
				btn.style.cursor = 'pointer';
				btn.style.fontFamily = 'inherit';
				btn.style.fontSize = '11px';
				btn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					showDropdown(btn, getEntries());
				});
				menuBar.append(btn);
			};

			addMenuButton('File', () => [
				{
					label: 'Run...',
					action: () => {
						if (activeNtKernel) {
							withWin32SessionDesktopApi(sessionApi, 'win31', () => {
								void openWin32RunDialog(
									sessionApi,
									activeNtKernel!,
									{ title: 'Run', prompt: 'Command Line:', workingDir: cfg.windowsDir, flags: 0 },
									win,
									profile,
								);
							});
						}
					},
				},
				{
					label: 'Open File Manager',
					action: () =>
						openWin31FileManager(sessionApi, () => activeNtKernel, cfg.windowsDir, launchWin31Command, focusGroupByFile),
				},
				{
					label: 'Exit Windows...',
					action: () => win.close(),
				},
			]);
			addMenuButton('Options', () => [
				{ label: 'Auto Arrange', action: () => cascadeGroups() },
				{ label: 'Minimize on Use', action: () => {} },
			]);
			addMenuButton('Window', () => [
				{ label: 'Cascade', action: () => cascadeGroups() },
				{ label: 'Tile', action: () => tileGroups() },
				...activeGroups.map((g, i) => ({
					label: `${i + 1} ${g.title}`,
					action: () => focusGroupWindow(g.id),
				})),
			]);
			addMenuButton('Help', () => [
				{
					label: 'About Program Manager...',
					action: () => {
						withWin32SessionDesktopApi(sessionApi, 'win31', () => {
							openWin32MessageBox(
								sessionApi,
								{
									hwnd: 0,
									caption: 'About Program Manager',
									text: `Microsoft ${cfg.title}\nProgram Manager\nGroups: ${activeGroups.map((g) => g.title).join(', ')}`,
									type: 0x40,
								},
								win,
							);
						});
					},
				},
			]);

			pmFrame.append(pmTitleBar, menuBar, mdiClient, resizeGrip);
			stage.appendChild(pmFrame);

			// Minimized Program Manager icon on the desktop when user clicks Minimize.
			const minimizedPmIcon = document.createElement('button');
			minimizedPmIcon.type = 'button';
			minimizedPmIcon.style.position = 'absolute';
			minimizedPmIcon.style.left = '18px';
			minimizedPmIcon.style.bottom = '18px';
			minimizedPmIcon.style.display = 'none';
			minimizedPmIcon.style.flexDirection = 'column';
			minimizedPmIcon.style.alignItems = 'center';
			minimizedPmIcon.style.gap = '3px';
			minimizedPmIcon.style.background = 'transparent';
			minimizedPmIcon.style.border = 'none';
			minimizedPmIcon.style.color = '#ffffff';
			minimizedPmIcon.style.cursor = 'pointer';
			minimizedPmIcon.style.fontFamily = 'inherit';
			minimizedPmIcon.style.fontSize = '11px';

			const minPmImg = document.createElement('img');
			minPmImg.src = w31('progman');
			minPmImg.width = 32;
			minPmImg.height = 32;
			minPmImg.alt = '';
			minPmImg.style.imageRendering = 'pixelated';
			const minPmLbl = document.createElement('span');
			minPmLbl.textContent = 'Program Manager';
			minPmLbl.style.background = '#000080';
			minPmLbl.style.padding = '1px 4px';
			minimizedPmIcon.append(minPmImg, minPmLbl);

			minimizedPmIcon.addEventListener('dblclick', () => {
				pmFrame.style.display = 'flex';
				minimizedPmIcon.style.display = 'none';
				sessionHost.bringToFront(pmFrame);
			});
			minimizedPmIcon.addEventListener('click', () => {
				pmFrame.style.display = 'flex';
				minimizedPmIcon.style.display = 'none';
				sessionHost.bringToFront(pmFrame);
			});
			stage.appendChild(minimizedPmIcon);

			minBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				pmFrame.style.display = 'none';
				minimizedPmIcon.style.display = 'flex';
			});
			sysMenuBtn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				showDropdown(sysMenuBtn, [
					{ label: 'Restore / Maximize', action: () => toggleMaximize() },
					{
						label: 'Minimize',
						action: () => {
							pmFrame.style.display = 'none';
							minimizedPmIcon.style.display = 'flex';
						},
					},
					{ label: 'Close', action: () => win.close() },
				]);
			});

			// Desktop right-click context menu.
			let desktopCtxMenu: HTMLElement | null = null;
			const closeDesktopCtx = (): void => {
				if (desktopCtxMenu) {
					desktopCtxMenu.remove();
					desktopCtxMenu = null;
				}
			};
			stage.addEventListener('pointerdown', (ev) => {
				if (desktopCtxMenu && !desktopCtxMenu.contains(ev.target as Node)) {
					closeDesktopCtx();
				}
			});
			stage.addEventListener('contextmenu', (ev) => {
				if (pmFrame.contains(ev.target as Node)) return;
				ev.preventDefault();
				closeDesktopCtx();
				const rect = stage.getBoundingClientRect();
				const ctx = document.createElement('div');
				ctx.style.position = 'absolute';
				ctx.style.left = `${Math.max(4, ev.clientX - rect.left)}px`;
				ctx.style.top = `${Math.max(4, ev.clientY - rect.top)}px`;
				ctx.style.minWidth = '155px';
				ctx.style.background = '#c0c0c0';
				ctx.style.border = '1px solid #000000';
				ctx.style.boxShadow = 'inset 1px 1px 0 #ffffff, inset -1px -1px 0 #808080, 2px 2px 0 rgba(0,0,0,0.3)';
				ctx.style.zIndex = '9999';
				ctx.style.padding = '2px';
				const actions: Array<{ label: string; fn: () => void }> = [
					{
						label: 'Show Program Manager',
						fn: () => {
							pmFrame.style.display = 'flex';
							minimizedPmIcon.style.display = 'none';
							sessionHost.bringToFront(pmFrame);
						},
					},
					{
						label: 'Open File Manager',
						fn: () =>
							openWin31FileManager(sessionApi, () => activeNtKernel, cfg.windowsDir, launchWin31Command, focusGroupByFile),
					},
					{ label: 'Cascade Groups', fn: () => cascadeGroups() },
					{ label: 'Tile Groups', fn: () => tileGroups() },
					{
						label: 'Run...',
						fn: () => {
							if (activeNtKernel) {
								withWin32SessionDesktopApi(sessionApi, 'win31', () => {
									void openWin32RunDialog(
										sessionApi,
										activeNtKernel!,
										{ title: 'Run', prompt: 'Command Line:', workingDir: cfg.windowsDir, flags: 0 },
										win,
										profile,
									);
								});
							}
						},
					},
					{
						label: `About ${cfg.title}`,
						fn: () => launchWin31Command('winver.exe'),
					},
				];
				for (const act of actions) {
					const b = document.createElement('button');
					b.type = 'button';
					b.textContent = act.label;
					b.style.display = 'block';
					b.style.width = '100%';
					b.style.textAlign = 'left';
					b.style.padding = '3px 10px';
					b.style.border = 'none';
					b.style.background = 'transparent';
					b.style.color = '#000000';
					b.style.cursor = 'pointer';
					b.style.fontFamily = 'inherit';
					b.style.fontSize = '11px';
					b.addEventListener('mouseenter', () => {
						b.style.background = '#000080';
						b.style.color = '#ffffff';
					});
					b.addEventListener('mouseleave', () => {
						b.style.background = 'transparent';
						b.style.color = '#000000';
					});
					b.addEventListener('click', () => {
						closeDesktopCtx();
						act.fn();
					});
					ctx.append(b);
				}
				stage.appendChild(ctx);
				desktopCtxMenu = ctx;
			});

			const stopRuntime = (): void => {
				closeDropdown();
				closeDesktopCtx();
				sessionHost.closeAll();
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (processHandle) {
					processHandle.unregister();
					processHandle = null;
				}
				activeNtKernel = null;
			};

			const loadProgmanBinary = async (ntFs: NtKernel['fs']): Promise<Uint8Array | null> => {
				const candidateOsIds = [...new Set([cfg.catalogOsId, 'winnt351', 'winnt4', 'win2k'])];
				const settled = await Promise.allSettled(
					candidateOsIds.map(async (osId) => {
						const materialized = await ensureCatalogBinary(
							osId as Parameters<typeof ensureCatalogBinary>[0],
							'progman.exe',
							ntFs,
							{ signal: abortController.signal },
						);
						if (materialized && materialized.bytes.byteLength >= 64) {
							const sha = (materialized.resolved.entry as { sha256?: string }).sha256;
							if (sha) void defaultAotWasmLoader.compileModuleForSha256(sha);
							return materialized.bytes;
						}
						return null;
					}),
				);
				for (const res of settled) {
					if (res.status === 'fulfilled' && res.value) {
						return res.value;
					}
				}
				return null;
			};

			const boot = async (): Promise<void> => {
				try {
					void ensureAppPreviewCatalogWarmed();
					void getPeStubRegistry().catch(() => null);
					void defaultAotWasmLoader.prefetchAotModulesParallel(['progman.exe']);

					const vibeKernel = await getKernel();
					if (disposed) return;

					// Fetch progman.exe in parallel with prefix provisioning, kernel init, and Win3.1 FS seeding.
					const exeBytesPromise = loadProgmanBinary(vibeKernel.fs);

					await provisionWindowsPrefix(profile, vibeKernel.fs).catch(() => {});
					if (disposed) return;

					const ntKernel = await initNtKernelForProfile(vibeKernel.fs, profile);
					if (disposed) return;
					activeNtKernel = ntKernel;

					// Seed authentic Win3.1 directories, PROGMAN.INI, group files, and README.WRI in parallel.
					const winDirPosix = ntKernel.objectManager.windowsToPosix(cfg.windowsDir).replace(/\/+$/, '');
					const cRootPosix = ntKernel.objectManager.windowsToPosix('C:\\').replace(/\/+$/, '');
					await Promise.all([
						ntKernel.fs.mkdir(`${winDirPosix}/SYSTEM`, { recursive: true }).catch(() => {}),
						ntKernel.fs.mkdir(`${cRootPosix}/DOS`, { recursive: true }).catch(() => {}),
						ntKernel.fs.mkdir(`${cRootPosix}/TEMP`, { recursive: true }).catch(() => {}),
					]);
					const progmanIniLines = [
						'[Settings]',
						'Window=48 32 808 542 1',
						'display.drv=vga.drv',
						`Order=${cfg.groups.map((_, i) => i + 1).join(' ')}`,
						'AutoArrange=1',
						'',
						'[Groups]',
						...cfg.groups.map((g, i) => `Group${i + 1}=${cfg.windowsDir}\\${g.grpFile}`),
						'',
					].join('\r\n');
					await Promise.all([
						ntKernel.fs.writeFile(`${winDirPosix}/PROGMAN.INI`, progmanIniLines).catch(() => {}),
						ntKernel.fs
							.writeFile(
								`${winDirPosix}/README.WRI`,
								`Microsoft ${cfg.title}\r\n\r\nWelcome to ${cfg.title} Program Manager.\r\nDefault groups: Main, Accessories, Games, StartUp.\r\nUse File Manager (WINFILE.EXE) to browse drives and folders.\r\n`,
							)
							.catch(() => {}),
						ntKernel.fs
							.writeFile(
								`${winDirPosix}/WIN.INI`,
								`[windows]\r\nload=\r\nrun=\r\nDesktop=${cfg.title}\r\n`,
							)
							.catch(() => {}),
						...cfg.groups.map((g) =>
							ntKernel.fs
								.writeFile(
									`${winDirPosix}/${g.grpFile}`,
									`[${g.title}]\r\n${g.items.map((it) => `${it.label}=${it.command}`).join('\r\n')}\r\n`,
								)
								.catch(() => {}),
						),
					]);

					processHandle = registerLiveWin32Process({
						imageName: 'progman.exe',
						windowTitle: cfg.title,
						workingSetBytes: 12 * 1024 * 1024,
						terminate: () => win.close(),
					});

					const exeBytes = await exeBytesPromise;
					if (disposed || !exeBytes) return;

					const exeFullPath = `${cfg.windowsDir}\\progman.exe`;
					const wv2Host = createWin32WebView2Host(stage);
					const hleKernel = await createMainThreadHleKernel({
						kernel: ntKernel,
						commandLine: exeFullPath,
						pid: processHandle?.pid,
						compatProfile: profile,
						screenWidth: Math.max(320, Math.round(stage.clientWidth || 1024)),
						screenHeight: Math.max(240, Math.round(stage.clientHeight || 650)),
						systemProvider: win32SystemProvider,
						webView2HostAdapter: wv2Host.adapter,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onShutdown: () => {
								if (!disposed) {
									stopRuntime();
									win.close();
								}
							},
							onShellExecute: (req) => {
								if (disposed) return false;
								return withWin32SessionDesktopApi(sessionApi, 'win31', () =>
									withWin32CompatProfile(profile, () =>
										handleWin32ShellExecute(sessionApi, req, profile),
									),
								);
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return withWin32SessionDesktopApi(sessionApi, 'win31', () =>
									withWin32CompatProfile(profile, () =>
										openWin32RunDialog(sessionApi, ntKernel, req, win, profile),
									),
								);
							},
						},
					});

					await hleKernel.loadBundle({
						exeName: 'progman.exe',
						files: { 'progman.exe': exeBytes },
						cwd: cfg.windowsDir,
					});
					if (disposed) return;

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 2_000_000,
						maxWallMs: 8,
						frameIntervalMs: 32,
						onError: () => {
							// Keep the Program Manager shell usable even if legacy progman.exe traps.
						},
					});
				} catch {
					// the Program Manager frame stays up without progman.exe
				}
			};

			void boot();

			return () => {
				disposed = true;
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

export interface RealExplorerDesktopOptions {
	// 'reactos' runs the ReactOS install on the vibedos-reactos disk: its explorer.exe, its
	// shell32, comctl32 and browseui, its registry and its wallpaper, with the HRT metrics of
	// the classic (Windows 2000) profile it is compatible with
	guestSystem?: 'reactos';
}

export function openRealExplorerDesktop(
	api: DesktopAPI,
	profile: Win32CompatProfile,
	icon: string,
	options: RealExplorerDesktopOptions = {},
): DesktopWindow {
	const reactos = options.guestSystem === 'reactos';
	const cfg = reactos ? REACTOS_DESKTOP_CONFIG : (REAL_EXPLORER_DESKTOP_CONFIGS[profile] ?? REAL_EXPLORER_DESKTOP_CONFIGS.winxp);
	const taskbarInsetPx =
		profile === 'win11' ? 48 : profile === 'win7' || profile === 'win81' || profile === 'win10' ? 40 : 30;
	return api.openWindow({
		title: cfg.title,
		appId: reactos ? 'reactos-desktop' : `${profile}-desktop`,
		icon,
		width: 1080,
		height: 700,
		minWidth: 720,
		minHeight: 480,
		render(win) {
			win.content.style.padding = '0';
			win.content.style.overflow = 'hidden';
			win.content.style.position = 'relative';

			const stage = document.createElement('div');
			stage.style.position = 'relative';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.overflow = 'hidden';
			stage.style.backgroundColor = cfg.desktopColor;
			if (cfg.wallpaperUrl) {
				stage.style.backgroundImage = `url("${cfg.wallpaperUrl}")`;
				stage.style.backgroundSize = 'cover';
				stage.style.backgroundPosition = 'center';
				stage.style.backgroundRepeat = 'no-repeat';
			}
			win.content.appendChild(stage);

			const sessionHost = createInSessionDesktopApi(api, stage, profile, { bottomInsetPx: taskbarInsetPx });
			const sessionApi = sessionHost.api;

			let errorBanner: HTMLDivElement | null = null;
			const showError = (headline: string, err: unknown): void => {
				const detail = err instanceof Error ? err.message : String(err);
				if (!errorBanner) {
					errorBanner = document.createElement('div');
					errorBanner.style.position = 'absolute';
					errorBanner.style.left = '14px';
					errorBanner.style.bottom = `${taskbarInsetPx + 14}px`;
					errorBanner.style.padding = '6px 11px';
					errorBanner.style.borderRadius = '2px';
					errorBanner.style.background = 'rgba(127, 29, 29, 0.92)';
					errorBanner.style.color = '#f8fafc';
					errorBanner.style.fontFamily = '"Segoe UI", "Tahoma", sans-serif';
					errorBanner.style.fontSize = '12px';
					errorBanner.style.zIndex = '99990';
				}
				errorBanner.textContent = `${headline}: ${detail}`;
				if (!errorBanner.parentNode) {
					stage.appendChild(errorBanner);
				}
			};

			let disposed = false;
			const abortController = new AbortController();
			const fetchChunk = async (url: string): Promise<Uint8Array> => {
				if (abortController.signal.aborted) {
					throw new DOMException('Aborted', 'AbortError');
				}
				let response: Response;
				try {
					response = await fetch(url, { mode: 'cors', signal: abortController.signal });
					if (!response.ok) {
						throw new Error(`HTTP ${response.status}`);
					}
				} catch (directErr) {
					if (abortController.signal.aborted) throw directErr;
					response = await stompFetch(url, { signal: abortController.signal });
					if (!response.ok) {
						throw new Error(`HTTP ${response.status}`);
					}
				}
				return new Uint8Array(await response.arrayBuffer());
			};
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			let detachRenderer: (() => void) | null = null;
			let resizeObserver: ResizeObserver | null = null;
			let activeHleKernel: X86HleKernel | null = null;
			let processHandle: LiveWin32ProcessHandle | null = null;
			let explorerTreeSink: ReturnType<typeof createCoalescedTreeSink> | null = null;

			let renderer: Win32HtmlRenderer | null = new Win32HtmlRenderer(stage, {
				theme: 'win2k',
				winTheme: winThemeForProfile(profile),
				osProfile: profile,
				embedded: false,
				// the ReactOS shell draws its own desktop, taskbar and folder views; the HTML
				// desktop icons, taskbar and start menu are only for the HRT shell32
				desktopShell: !reactos,
			});

			const stopRuntime = (): void => {
				sessionHost.closeAll();
				if (explorerTreeSink) {
					explorerTreeSink.dispose();
					explorerTreeSink = null;
				}
				if (resizeObserver) {
					resizeObserver.disconnect();
					resizeObserver = null;
				}
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (detachRenderer) {
					detachRenderer();
					detachRenderer = null;
				}
				if (renderer) {
					renderer.destroy();
					renderer = null;
				}
				if (processHandle) {
					processHandle.unregister();
					processHandle = null;
				}
				activeHleKernel = null;
			};

			processHandle = registerLiveWin32Process({
				imageName: 'explorer.exe',
				windowTitle: cfg.title,
				workingSetBytes: 24 * 1024 * 1024,
				terminate: () => {
					if (!disposed) {
						stopRuntime();
						win.close();
					}
				},
			});

			const loadExplorerBinary = async (ntFs: NtFsLike): Promise<Uint8Array> => {
				// 1. Live Brotli software catalog (real x86 explorer.exe for all 10 Windows editions)
				const catalogBytes = await tryLoadCatalogBinaryForProfile(
					ntFs,
					profile,
					'explorer.exe',
					abortController.signal,
				);
				if (catalogBytes && catalogBytes.byteLength >= 64) {
					return catalogBytes;
				}

				// 2. Race direct remote explorer.exe mirror + fallback catalog profiles in parallel.
				const rawFallbackProfiles: Win32CompatProfile[] =
					profile === 'win2k' || profile === 'winnt4' ? ['win2k', 'winxp'] : ['winxp', 'win2k'];
				const fallbackProfiles: Win32CompatProfile[] = rawFallbackProfiles.filter(
					(fb) => fb !== profile,
				);
				const [remoteRes, ...fbResults] = await Promise.allSettled([
					REMOTE_EXPLORER_EDITIONS.has(profile)
						? fetchChunk(`https://pages.eli.gift/vibedos/explorers/${profile}/explorer.exe`)
						: Promise.resolve(null),
					...fallbackProfiles.map((fbProfile) =>
						tryLoadCatalogBinaryForProfile(
							ntFs,
							fbProfile,
							'explorer.exe',
							abortController.signal,
						),
					),
				]);
				if (remoteRes.status === 'fulfilled' && remoteRes.value && remoteRes.value.byteLength >= 64) {
					return remoteRes.value;
				}
				for (const fbRes of fbResults) {
					if (fbRes.status === 'fulfilled' && fbRes.value && fbRes.value.byteLength >= 64) {
						return fbRes.value;
					}
				}
				throw new Error(`Could not locate real explorer.exe binary for ${profile} in software catalog.`);
			};

			// performance marks (vibeos-explorer:<profile>:<phase>) let tooling/smoke-hle-desktop.mjs
			// report where the time from launch to an interactive desktop goes
			const markBoot = (phase: string): void => {
				performance.mark(`vibeos-explorer:${profile}:${phase}`);
			};
			markBoot('open');

			const boot = async (): Promise<void> => {
				try {
					void ensureAppPreviewCatalogWarmed();
					void getPeStubRegistry().catch(() => null);
					// one request for explorer.exe, the release catalog files and hives the session
					// reads, and its AOT module (src/nt/appBundles.ts)
					void openAppBundle(`${profile}-hle-desktop`).then((hit) => {
						if (!hit) void defaultAotWasmLoader.prefetchAotModulesParallel(['explorer.exe']);
					});

					const vibeKernel = await getKernel();
					if (disposed || !renderer) return;
					markBoot('kernel');

					// Fetch explorer.exe in parallel with prefix provisioning and NT kernel/hive init.
					let shellDlls: Record<string, Uint8Array> = {};
					const [ntKernel, exeBytes] = reactos
						? await prepareReactOsSession(vibeKernel.fs).then((session) => {
								shellDlls = session.images.dlls;
								return [session.ntKernel, session.images.explorer] as const;
							})
						: await Promise.all([
							provisionWindowsPrefix(profile, vibeKernel.fs)
								.catch(() => {})
								.then(() => {
									markBoot('prefix');
									return initNtKernelForProfile(vibeKernel.fs, profile);
								})
								.then((nk) => {
									markBoot('ntkernel');
									return nk;
								}),
							loadExplorerBinary(vibeKernel.fs).then((bytes) => {
								markBoot('exe');
								return bytes;
							}),
						]);
					if (disposed || !renderer) return;

					resetExplorerDllState();

					// Seed unified Games, Accessories, and Applications shortcuts into the prefix VFS
					// so browsing C:\Program Files\Microsoft Games or Start Menu\Programs shows every shipped title.
					void seedUnifiedExplorerShortcuts(ntKernel).catch(() => {});

					const initialWidth = Math.max(320, Math.round(stage.clientWidth || 1080));
					const initialHeight = Math.max(240, Math.round(stage.clientHeight || 670));
					const exeFullPath = `${cfg.windowsDir}\\explorer.exe`;
					let sawShellWindow = false;
					explorerTreeSink = createCoalescedTreeSink((tree) => {
						if (disposed || !renderer) return;
						renderer.renderWindowTree(tree);
					});

					const wv2Host = createWin32WebView2Host(stage);
					const hleKernel = await createMainThreadHleKernel({
						kernel: ntKernel,
						commandLine: exeFullPath,
						pid: processHandle?.pid,
						compatProfile: profile,
						screenWidth: initialWidth,
						screenHeight: initialHeight,
						systemProvider: win32SystemProvider,
						webView2HostAdapter: wv2Host.adapter,
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onShutdown: () => {
								if (!disposed) {
									stopRuntime();
									win.close();
								}
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								if (tree.windows.length > 0 && !sawShellWindow) {
									sawShellWindow = true;
									markBoot('first-window');
								}
								explorerTreeSink?.push(tree);
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								renderer.updateFramebuffer(hwnd, width, height, rgba);
							},
							onMessageBox: (event) => {
								if (!disposed) {
									withWin32SessionDesktopApi(sessionApi, profile, () => {
										openWin32MessageBox(sessionApi, event, win);
									});
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									withWin32SessionDesktopApi(sessionApi, profile, () => {
										openWin32HtmlHelp(sessionApi, helpFile, command);
									});
								}
							},
							onFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32FileDialog(ntKernel, req);
							},
							onFontDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return withWin32SessionDesktopApi(sessionApi, profile, () =>
									openWin32FontDialog(sessionApi, req, win, profile),
								);
							},
							onColorDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return withWin32SessionDesktopApi(sessionApi, profile, () =>
									openWin32ColorDialog(sessionApi, req, win, profile),
								);
							},
							onShellExecute: (req) => {
								if (disposed) return false;
								return withWin32SessionDesktopApi(sessionApi, profile, () =>
									withWin32CompatProfile(profile, () =>
										withWin32SessionShutdown(() => {
											if (!disposed) {
												stopRuntime();
												win.close();
											}
										}, () => handleWin32ShellExecute(sessionApi, req, profile)),
									),
								);
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return withWin32SessionDesktopApi(sessionApi, profile, () =>
									withWin32CompatProfile(profile, () =>
										openWin32RunDialog(sessionApi, ntKernel, req, win, profile),
									),
								);
							},
							onBrowseFolder: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32BrowseFolder(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
							onExit: (exitCode, reason) => {
								if (disposed) return;
								if (exitCode === 0 && reason === 'post-quit') {
									stopRuntime();
									win.close();
								}
							},
						},
					});
					activeHleKernel = hleKernel;

					await hleKernel.loadBundle({
						exeName: 'explorer.exe',
						files: { 'explorer.exe': exeBytes, ...shellDlls },
						cwd: cfg.windowsDir,
						env: reactos ? REACTOS_SESSION_ENV : undefined,
					});
					if (reactos) {
						await activateReactOsVisualStyle(hleKernel);
						const chrome = await loadReactOsVisualStyleChrome(ntKernel, '[data-w32-visual-style="reactos"]');
						if (chrome && !disposed) {
							stage.dataset.w32VisualStyle = 'reactos';
							const style = document.createElement('style');
							style.textContent = chrome.css;
							stage.appendChild(style);
							hleKernel.win32.setNonClientMetricsOverride({ captionHeight: chrome.captionHeight });
						}
					}
					if (disposed || !renderer) return;
					markBoot('bundle');

					detachRenderer = renderer.attachToKernel(hleKernel);
					const initialTree = hleKernel.getWindowTreeSnapshot();
					renderer.renderWindowTree(initialTree);
					if (typeof ResizeObserver !== 'undefined') {
						resizeObserver = new ResizeObserver(() => {
							if (disposed || !activeHleKernel) return;
							const w = Math.round(stage.clientWidth);
							const h = Math.round(stage.clientHeight);
							if (w >= 320 && h >= 240) {
								activeHleKernel.setScreenSize(w, h);
							}
						});
						resizeObserver.observe(stage);
					}

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 4_000_000,
						maxWallMs: 12,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (result.exitCode === 0 && sawShellWindow) {
								stopRuntime();
								win.close();
								return;
							}
							const extra = result.stderr.trim() || result.stdout.trim();
							const detail = extra
								? `${cfg.title} session exited (${result.exitCode}): ${extra}`
								: `${cfg.title} session exited with code ${result.exitCode} after ${result.instructions} instructions`;
							showError(`${cfg.title} exited`, new Error(detail));
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							showError(`${cfg.title} runtime error`, err);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					showError(`Failed to start ${cfg.title}`, err);
				}
			};

			void boot();

			return () => {
				disposed = true;
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

// ---------------------------------------------------------------------------
// Portable multi-version .vapp.br app runner, DOS runner, Start Menu tree,
// and Portable Windows Catalog browser (103 apps / 439 OS versions).
// ---------------------------------------------------------------------------

function seedUnifiedExplorerShortcuts(ntKernel: NtKernel): Promise<void> {
	const cRoot = ntKernel.objectManager.windowsToPosix('C:\\').replace(/\/+$/, '');
	const sanitizeName = (label: string): string =>
		label.replace(/[\\/:*?"<>|]+/g, '').trim() || 'App';
	const writeGroup = async (dirPosix: string, items: readonly UnifiedMasterShortcutSpec[]): Promise<void> => {
		await ntKernel.fs.mkdir(dirPosix, { recursive: true }).catch(() => {});
		await Promise.all(
			items.map((item) => {
				const fileName = `${sanitizeName(item.label)}.bat`;
				const body = `@echo off\r\nstart "" ${item.command}\r\n`;
				return ntKernel.fs.writeFile(`${dirPosix}/${fileName}`, body).catch(() => {});
			}),
		);
	};
	return Promise.all([
		writeGroup(`${cRoot}/Program Files/Microsoft Games`, UNIFIED_MASTER_GAMES),
		writeGroup(`${cRoot}/Documents and Settings/All Users/Start Menu/Programs/Games`, UNIFIED_MASTER_GAMES),
		writeGroup(`${cRoot}/Documents and Settings/All Users/Start Menu/Programs/Accessories`, UNIFIED_MASTER_ACCESSORIES),
		writeGroup(`${cRoot}/Documents and Settings/All Users/Start Menu/Programs/Applications`, UNIFIED_MASTER_APPS),
		writeGroup(`${cRoot}/ProgramData/Microsoft/Windows/Start Menu/Programs/Games`, UNIFIED_MASTER_GAMES),
		writeGroup(`${cRoot}/ProgramData/Microsoft/Windows/Start Menu/Programs/Accessories`, UNIFIED_MASTER_ACCESSORIES),
		writeGroup(`${cRoot}/ProgramData/Microsoft/Windows/Start Menu/Programs/Applications`, UNIFIED_MASTER_APPS),
	]).then(() => {});
}

export interface PortableStartMenuItem {
	appId: string;
	displayName: string;
	category: string;
	kind: PortableAppKind;
	versionId: string;
	osId: string;
	osName: string;
	versionLabel: string;
	arch: string;
	entrypoint: string;
	installDir: string;
	fileCount: number;
	rawBytes: number;
	registryKeyCount: number;
	startMenuPath: string[];
	launchCommand?: string;
}

export interface PortableStartMenuFolder {
	name: string;
	path: string[];
	folders: PortableStartMenuFolder[];
	items: PortableStartMenuItem[];
	totalItems: number;
}

export interface OpenPortableVappOptions {
	osId?: string;
	versionId?: string;
	compatProfile?: Win32CompatProfile;
	title?: string;
	icon?: string;
	args?: readonly string[];
	width?: number;
	height?: number;
}

const PORTABLE_START_MENU_UNIFIED_ROOTS: readonly string[] = [
	'Games',
	'Applications',
	'Accessories',
	'System Tools',
];

const PORTABLE_START_MENU_EDITIONS: ReadonlyArray<{ osId: string; folderName: string }> = [
	{ osId: 'msdos', folderName: 'MS-DOS' },
	{ osId: 'drdos9', folderName: 'DR-DOS 9' },
	{ osId: 'win2', folderName: 'Windows 2.0 Apps' },
	{ osId: 'win30', folderName: 'Windows 3.0 Apps' },
	{ osId: 'win31', folderName: 'Windows 3.1 Apps' },
	{ osId: 'winnt31', folderName: 'Windows NT 3.1 Apps' },
	{ osId: 'winnt351', folderName: 'Windows NT 3.51 Apps' },
	{ osId: 'win95', folderName: 'Windows 95 Apps' },
	{ osId: 'win98', folderName: 'Windows 98 Apps' },
	{ osId: 'winme', folderName: 'Windows ME Apps' },
	{ osId: 'winnt4', folderName: 'Windows NT 4.0 Apps' },
	{ osId: 'win2k', folderName: 'Windows 2000 Apps' },
	{ osId: 'winxp', folderName: 'Windows XP Apps' },
	{ osId: 'win7', folderName: 'Windows 7 Apps' },
	{ osId: 'win81', folderName: 'Windows 8.1 Apps' },
	{ osId: 'win10', folderName: 'Windows 10 Apps' },
	{ osId: 'win11', folderName: 'Windows 11 Apps' },
];

const PORTABLE_START_MENU_ROOT_ORDER: readonly string[] = [
	...PORTABLE_START_MENU_UNIFIED_ROOTS,
	...PORTABLE_START_MENU_EDITIONS.map((e) => e.folderName),
];

type UnifiedCatalogBucket = 'Games' | 'Accessories' | 'Applications' | 'System Tools';

const BUILTIN_CATALOG_ENTRIES: ReadonlyArray<{
	bucket: UnifiedCatalogBucket;
	item: Omit<PortableStartMenuItem, 'startMenuPath'>;
}> = [
	{
		bucket: 'Games',
		item: {
			appId: 'game-doom-win32',
			displayName: 'Doom',
			category: 'games',
			kind: 'builtin',
			versionId: 'win32',
			osId: 'win95',
			osName: 'Windows 95 / Win32',
			versionLabel: 'Win32',
			arch: 'x86',
			entrypoint: 'doom.exe',
			installDir: 'C:\\Program Files\\Doom',
			fileCount: 2,
			rawBytes: 4 * 1024 * 1024,
			registryKeyCount: 0,
			launchCommand: 'doom.exe',
		},
	},
	{
		bucket: 'Games',
		item: {
			appId: 'game-minecraft-1122',
			displayName: 'Minecraft 1.12.2',
			category: 'games',
			kind: 'builtin',
			versionId: '1.12.2',
			osId: 'win7',
			osName: 'Windows / Java',
			versionLabel: '1.12.2',
			arch: 'x86',
			entrypoint: 'minecraft.exe',
			installDir: 'C:\\Program Files\\Minecraft',
			fileCount: 1,
			rawBytes: 10 * 1024 * 1024,
			registryKeyCount: 0,
			launchCommand: 'minecraft',
		},
	},
	{
		bucket: 'Applications',
		item: {
			appId: 'winxp-supermium',
			displayName: 'Supermium',
			category: 'internet',
			kind: 'builtin',
			versionId: 'win32',
			osId: 'winxp',
			osName: 'Windows XP+',
			versionLabel: 'Chromium',
			arch: 'x86',
			entrypoint: 'supermium.exe',
			installDir: 'C:\\Program Files\\Supermium',
			fileCount: 1,
			rawBytes: 2 * 1024 * 1024,
			registryKeyCount: 0,
			launchCommand: 'supermium.exe',
		},
	},
	{
		bucket: 'Accessories',
		item: {
			appId: 'winxp-clipbrd',
			displayName: 'Clipboard Viewer',
			category: 'accessories',
			kind: 'builtin',
			versionId: 'winxp',
			osId: 'winxp',
			osName: 'Windows Inbox',
			versionLabel: 'Inbox',
			arch: 'x86',
			entrypoint: 'clipbrd.exe',
			installDir: 'C:\\Windows\\System32',
			fileCount: 1,
			rawBytes: 120 * 1024,
			registryKeyCount: 0,
			launchCommand: 'clipbrd.exe',
		},
	},
	{
		bucket: 'Accessories',
		item: {
			appId: 'winxp-osk',
			displayName: 'On-Screen Keyboard',
			category: 'accessories',
			kind: 'builtin',
			versionId: 'winxp',
			osId: 'winxp',
			osName: 'Windows Inbox',
			versionLabel: 'Inbox',
			arch: 'x86',
			entrypoint: 'osk.exe',
			installDir: 'C:\\Windows\\System32',
			fileCount: 1,
			rawBytes: 215 * 1024,
			registryKeyCount: 0,
			launchCommand: 'osk.exe',
		},
	},
	{
		bucket: 'Accessories',
		item: {
			appId: 'win7-snippingtool',
			displayName: 'Snipping Tool',
			category: 'accessories',
			kind: 'builtin',
			versionId: 'win7',
			osId: 'win7',
			osName: 'Windows Inbox',
			versionLabel: 'Inbox',
			arch: 'x86',
			entrypoint: 'SnippingTool.exe',
			installDir: 'C:\\Windows\\System32',
			fileCount: 1,
			rawBytes: 380 * 1024,
			registryKeyCount: 0,
			launchCommand: 'snippingtool.exe',
		},
	},
	{
		bucket: 'System Tools',
		item: {
			appId: 'win-control-panel',
			displayName: 'Control Panel',
			category: 'system-tools',
			kind: 'builtin',
			versionId: 'inbox',
			osId: 'win7',
			osName: 'Windows Inbox',
			versionLabel: 'Inbox',
			arch: 'x86',
			entrypoint: 'control.exe',
			installDir: 'C:\\Windows\\System32',
			fileCount: 1,
			rawBytes: 160 * 1024,
			registryKeyCount: 0,
			launchCommand: 'control.exe',
		},
	},
];

function classifyPortableAppBucket(app: PortableAppIndex['apps'][string]): UnifiedCatalogBucket {
	const cat = (app.category || '').trim().toLowerCase();
	if (cat === 'games') return 'Games';
	if (cat === 'accessories') return 'Accessories';
	if (
		cat === 'system-tools' ||
		cat === 'shell' ||
		cat === 'subsystem' ||
		cat === 'runtime' ||
		cat === 'themes' ||
		cat === 'benchmark' ||
		cat === 'emulators'
	) {
		return 'System Tools';
	}
	return 'Applications';
}

const DEFAULT_VERSION_OS_PRIORITY: readonly string[] = [
	'win2k',
	'winxp',
	'win95',
	'win98',
	'win7',
	'win31',
	'winme',
	'winnt4',
	'win30',
	'win10',
	'win11',
	'msdos',
];

function selectBestPortableVersionForOs(
	app: PortableAppIndex['apps'][string],
	targetOsId?: string,
): PortableAppIndex['apps'][string]['versions'][number] | null {
	if (!app.versions || app.versions.length === 0) return null;
	if (targetOsId) {
		const normTarget = targetOsId.trim().toLowerCase();
		const exact = app.versions.find((v) => v.osId.toLowerCase() === normTarget);
		if (exact) return exact;
		const chain = getOsFallbackChain(normTarget);
		for (const fbOs of chain) {
			const hit = app.versions.find((v) => v.osId.toLowerCase() === fbOs.toLowerCase());
			if (hit) return hit;
		}
	}
	for (const prefOs of DEFAULT_VERSION_OS_PRIORITY) {
		const hit = app.versions.find((v) => v.osId.toLowerCase() === prefOs);
		if (hit) return hit;
	}
	return app.versions[0] ?? null;
}

function buildPortableStartMenuTreeFromIndex(index: PortableAppIndex): PortableStartMenuFolder {
	const root: PortableStartMenuFolder = {
		name: 'Portable Windows Apps',
		path: [],
		folders: [],
		items: [],
		totalItems: 0,
	};
	const folderMap = new Map<string, PortableStartMenuFolder>();
	folderMap.set('', root);

	const getOrCreateFolder = (segments: readonly string[]): PortableStartMenuFolder => {
		let parent = root;
		const acc: string[] = [];
		for (const rawSeg of segments) {
			const seg = rawSeg.trim();
			if (!seg) continue;
			acc.push(seg);
			const key = acc.join('\u0000');
			let folder = folderMap.get(key);
			if (!folder) {
				folder = {
					name: seg,
					path: [...acc],
					folders: [],
					items: [],
					totalItems: 0,
				};
				folderMap.set(key, folder);
				parent.folders.push(folder);
			}
			parent = folder;
		}
		return parent;
	};

	const toMenuItem = (
		app: PortableAppIndex['apps'][string],
		ver: PortableAppIndex['apps'][string]['versions'][number],
		path: readonly string[],
	): PortableStartMenuItem => ({
		appId: app.appId,
		displayName: app.displayName,
		category: app.category,
		kind: app.kind,
		versionId: ver.versionId,
		osId: ver.osId,
		osName: ver.osName,
		versionLabel: ver.versionLabel,
		arch: ver.arch,
		entrypoint: ver.entrypoint,
		installDir: ver.installDir,
		fileCount: ver.fileCount,
		rawBytes: ver.rawBytes,
		registryKeyCount: ver.registryKeyCount,
		startMenuPath: [...path],
	});

	const allApps = Object.values(index.apps);

	// 1. Unified top-level libraries (Games, Applications, Accessories, System Tools) with every shipped app.
	for (const app of allApps) {
		const bucket = classifyPortableAppBucket(app);
		const bestVer = selectBestPortableVersionForOs(app);
		if (!bestVer) continue;
		const folder = getOrCreateFolder([bucket]);
		folder.items.push(toMenuItem(app, bestVer, [bucket]));
	}
	for (const builtin of BUILTIN_CATALOG_ENTRIES) {
		const folder = getOrCreateFolder([builtin.bucket]);
		folder.items.push({ ...builtin.item, startMenuPath: [builtin.bucket] });
	}

	// 2. Complete per-edition folders so every Windows edition (Win 2.0, 3.0, 3.1, NT 3.1, 3.51,
	// 95, 98, ME, NT 4.0, 2000, XP, 7, 8.1, 10, 11, MS-DOS, DR-DOS) has the full unified Games,
	// Accessories, Applications, and System Tools libraries with zero edition-scattered gaps.
	for (const edition of PORTABLE_START_MENU_EDITIONS) {
		for (const app of allApps) {
			const bucket = classifyPortableAppBucket(app);
			const ver = selectBestPortableVersionForOs(app, edition.osId);
			if (!ver) continue;
			const path = [edition.folderName, bucket];
			const folder = getOrCreateFolder(path);
			folder.items.push(toMenuItem(app, ver, path));
		}
		for (const builtin of BUILTIN_CATALOG_ENTRIES) {
			const path = [edition.folderName, builtin.bucket];
			const folder = getOrCreateFolder(path);
			folder.items.push({ ...builtin.item, startMenuPath: path });
		}
	}

	const rootOrderIndex = (name: string): number => {
		const idx = PORTABLE_START_MENU_ROOT_ORDER.indexOf(name);
		return idx >= 0 ? idx : PORTABLE_START_MENU_ROOT_ORDER.length;
	};
	const bucketOrderIndex = (name: string): number => {
		const idx = PORTABLE_START_MENU_UNIFIED_ROOTS.indexOf(name);
		return idx >= 0 ? idx : PORTABLE_START_MENU_UNIFIED_ROOTS.length;
	};

	const sortAndCount = (node: PortableStartMenuFolder, depth: number): number => {
		node.folders.sort((a, b) => {
			if (depth === 0) {
				const ra = rootOrderIndex(a.name);
				const rb = rootOrderIndex(b.name);
				if (ra !== rb) return ra - rb;
			} else if (depth === 1) {
				const ba = bucketOrderIndex(a.name);
				const bb = bucketOrderIndex(b.name);
				if (ba !== bb) return ba - bb;
			}
			return a.name.localeCompare(b.name);
		});
		node.items.sort((a, b) => {
			const byName = a.displayName.localeCompare(b.displayName);
			if (byName !== 0) return byName;
			return a.versionLabel.localeCompare(b.versionLabel);
		});
		let total = node.items.length;
		for (const child of node.folders) {
			total += sortAndCount(child, depth + 1);
		}
		node.totalItems = total;
		return total;
	};

	sortAndCount(root, 0);
	return root;
}

const portableStartMenuTreeCache = new WeakMap<PortableAppIndex, PortableStartMenuFolder>();

export async function getPortableStartMenuTree(
	options?: PortableAppClientOptions,
): Promise<PortableStartMenuFolder> {
	const index = await fetchPortableAppIndex(options);
	const cached = portableStartMenuTreeCache.get(index);
	if (cached) return cached;
	const built = buildPortableStartMenuTreeFromIndex(index);
	portableStartMenuTreeCache.set(index, built);
	return built;
}

const VALID_WIN32_COMPAT_PROFILES = new Set<Win32CompatProfile>([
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

function mapOsIdToCompatProfile(osId?: string): Win32CompatProfile {
	const norm = (osId ?? '').trim().toLowerCase();
	if (VALID_WIN32_COMPAT_PROFILES.has(norm as Win32CompatProfile)) {
		return norm as Win32CompatProfile;
	}
	return 'win2k';
}

type PortableBinaryKind = 'pe' | 'mz' | 'com' | 'ne';

function detectPortableBinaryKind(bytes: Uint8Array, entrypoint: string): PortableBinaryKind {
	if (bytes.byteLength >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
		if (bytes.byteLength >= 0x40) {
			const peOff =
				(bytes[0x3c] | (bytes[0x3d] << 8) | (bytes[0x3e] << 16) | (bytes[0x3f] << 24)) >>> 0;
			if (peOff >= 0x40 && peOff + 4 <= bytes.byteLength) {
				if (
					bytes[peOff] === 0x50 &&
					bytes[peOff + 1] === 0x45 &&
					bytes[peOff + 2] === 0x00 &&
					bytes[peOff + 3] === 0x00
				) {
					return 'pe';
				}
				if (bytes[peOff] === 0x4e && bytes[peOff + 1] === 0x45) {
					return 'ne';
				}
			}
		}
		return 'mz';
	}
	if (/\.com$/i.test(entrypoint)) {
		return 'com';
	}
	return 'mz';
}

function domKeyToBiosKey(ev: KeyboardEvent): [number, number] | null {
	if (ev.ctrlKey && !ev.altKey && ev.key.length === 1) {
		const ch = ev.key.toUpperCase().charCodeAt(0);
		if (ch >= 0x41 && ch <= 0x5a) {
			return [0x2e, ch - 0x40];
		}
	}
	switch (ev.key) {
		case 'Enter':
			return [0x1c, 0x0d];
		case 'Backspace':
			return [0x0e, 0x08];
		case 'Tab':
			return [0x0f, 0x09];
		case 'Escape':
			return [0x01, 0x1b];
		case 'ArrowUp':
			return [0x48, 0x00];
		case 'ArrowDown':
			return [0x50, 0x00];
		case 'ArrowLeft':
			return [0x4b, 0x00];
		case 'ArrowRight':
			return [0x4d, 0x00];
		case 'Home':
			return [0x47, 0x00];
		case 'End':
			return [0x4f, 0x00];
		case 'PageUp':
			return [0x49, 0x00];
		case 'PageDown':
			return [0x51, 0x00];
		case 'Delete':
			return [0x53, 0x00];
		case 'Insert':
			return [0x52, 0x00];
		case 'F1':
			return [0x3b, 0x00];
		case 'F2':
			return [0x3c, 0x00];
		case 'F3':
			return [0x3d, 0x00];
		case 'F4':
			return [0x3e, 0x00];
		case 'F5':
			return [0x3f, 0x00];
		case 'F6':
			return [0x40, 0x00];
		case 'F7':
			return [0x41, 0x00];
		case 'F8':
			return [0x42, 0x00];
		case 'F9':
			return [0x43, 0x00];
		case 'F10':
			return [0x44, 0x00];
		default:
			break;
	}
	if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey) {
		const code = ev.key.charCodeAt(0);
		if (code >= 0x20 && code <= 0x7e) {
			return [0x00, code];
		}
	}
	return null;
}

export function openPortableVapp(
	api: DesktopAPI,
	appId: string,
	options?: OpenPortableVappOptions,
): DesktopWindow {
	const resolvedCompatProfile =
		options?.compatProfile ?? getActiveWin32CompatOverride() ?? mapOsIdToCompatProfile(options?.osId);
	const sessionShutdown = activeWin32SessionShutdown;
	const installOsId = options?.osId ?? resolvedCompatProfile;
	const windowTitle = options?.title ?? appId;
	const windowAppId = options?.versionId
		? `vapp-${appId}-${options.versionId}`
		: `vapp-${appId}`;
	const normalizedAppId = appId.trim().toLowerCase();
	if (
		normalizedAppId === 'dos-shell' ||
		normalizedAppId === 'command' ||
		normalizedAppId === 'command.com'
	) {
		return openProfileWin32App(api, 'cmd', resolvedCompatProfile ?? 'win2k', options?.args ?? [], {
			title: options?.title ?? 'MS-DOS Prompt (COMMAND.COM)',
			icon: options?.icon,
			id: windowAppId,
		});
	}
	const previewCandidates = [appId, options?.title];
	const initialPreview = lookupCachedAppPreview(previewCandidates);
	const windowMeta = resolvePreviewWindowMeta(initialPreview, {
		title: windowTitle,
		width: options?.width ?? 760,
		height: options?.height ?? 520,
		minWidth: 320,
		minHeight: 240,
	});

	const iconEra = resolveWin32IconEra(resolvedCompatProfile);
	const cachedAppIcon = extractedAppPeIconCache.get(normalizedAppId);
	let currentIcon =
		cachedAppIcon ??
		iconUrl(options?.icon ?? getWindowsEraIcon(iconEra, inferWindowsEraIconRoleForExe(appId)));

	return resolveWin32HostApi(api).openWindow({
		title: windowMeta.title,
		appId: windowAppId,
		icon: currentIcon,
		width: windowMeta.width,
		height: windowMeta.height,
		minWidth: windowMeta.minWidth,
		minHeight: windowMeta.minHeight,
		resizable: true,
		render: (win: DesktopWindow) => {
			const surfaceBg = win32SurfaceBgForProfile(resolvedCompatProfile);
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-win32-runner';
			root.style.position = 'relative';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.overflow = 'hidden';
			root.style.background = surfaceBg;
			root.style.border = '0';
			root.style.padding = '0';
			root.style.margin = '0';
			root.style.color = '#000000';
			root.style.fontFamily = '"Tahoma", "Noto Sans", sans-serif';
			root.style.fontSize = '12px';

			const stage = document.createElement('div');
			stage.style.flex = '1';
			stage.style.width = '100%';
			stage.style.height = '100%';
			stage.style.position = 'relative';
			stage.style.overflow = 'hidden';
			stage.style.display = 'block';
			stage.style.background = surfaceBg;
			stage.style.border = '0';
			stage.style.padding = '0';
			stage.style.margin = '0';

			const previewLayer = createWin32LaunchPreviewLayer({
				win,
				profile: resolvedCompatProfile,
				preview: initialPreview,
				lookupCandidates: previewCandidates,
				fallbackTitle: windowMeta.title,
			});

			root.append(stage, previewLayer.element);
			win.content.replaceChildren(root);

			const hideOverlay = (force = false): void => {
				previewLayer.dismiss(force);
			};

			const abortController = new AbortController();
			let disposed = false;
			let isConsoleApp = false;
			let renderer: Win32HtmlRenderer | null = null;
			let detachRenderer: (() => void) | null = null;
			let conhostView: MountedConhostView | null = null;
			let stepLoopHandle: X86HleStepLoopHandle | null = null;
			let dosRafId = 0;
			let dosKeyCleanup: (() => void) | null = null;
			let processHandle: LiveWin32ProcessHandle | null = null;
			let hostSyncCleanup: (() => void) | null = null;
			const stderrChunks: string[] = [];

			const stopRuntime = (): void => {
				if (dosRafId !== 0) {
					cancelAnimationFrame(dosRafId);
					dosRafId = 0;
				}
				if (dosKeyCleanup) {
					dosKeyCleanup();
					dosKeyCleanup = null;
				}
				if (processHandle) {
					processHandle.unregister();
					processHandle = null;
				}
				if (hostSyncCleanup) {
					hostSyncCleanup();
					hostSyncCleanup = null;
				}
				if (stepLoopHandle) {
					stepLoopHandle.stop();
					stepLoopHandle = null;
				}
				if (conhostView) {
					conhostView.dispose();
					conhostView = null;
				}
				if (detachRenderer) {
					detachRenderer();
					detachRenderer = null;
				}
				if (renderer) {
					renderer.destroy();
					renderer = null;
				}
			};

			const closeImmediately = (): void => {
				if (disposed) return;
				disposed = true;
				abortController.abort();
				stopRuntime();
				win.close();
			};

			const showError = (heading: string, err: unknown): void => {
				if (disposed) return;
				hideOverlay(true);
				stopRuntime();
				const { summary, detail } = formatError(err);

				const errorPane = document.createElement('div');
				errorPane.style.flex = '1';
				errorPane.style.display = 'flex';
				errorPane.style.flexDirection = 'column';
				errorPane.style.padding = '16px';
				errorPane.style.gap = '8px';
				errorPane.style.overflow = 'auto';
				errorPane.style.background = '#d4d0c8';
				errorPane.style.color = '#000000';
				errorPane.style.userSelect = 'text';

				const titleEl = document.createElement('div');
				titleEl.style.fontWeight = '700';
				titleEl.style.color = '#800000';
				titleEl.textContent = heading;

				const msgEl = document.createElement('pre');
				msgEl.style.margin = '0';
				msgEl.style.padding = '8px';
				msgEl.style.background = '#ffffff';
				msgEl.style.borderTop = '1px solid #808080';
				msgEl.style.borderLeft = '1px solid #808080';
				msgEl.style.borderRight = '1px solid #ffffff';
				msgEl.style.borderBottom = '1px solid #ffffff';
				msgEl.style.whiteSpace = 'pre-wrap';
				msgEl.style.wordBreak = 'break-word';
				msgEl.style.fontFamily = 'monospace';
				msgEl.style.fontSize = '11px';
				const lines = [summary];
				if (stderrChunks.length > 0) {
					lines.push('', 'stderr:', stderrChunks.join(''));
				}
				if (detail) {
					lines.push('', detail);
				}
				msgEl.textContent = lines.join('\n');

				errorPane.append(titleEl, msgEl);
				root.replaceChildren(errorPane);
			};

			const boot = async (): Promise<void> => {
				try {
					const launchArgs = (options?.args ?? []).filter((a) => a.length > 0);
					// Kick off preview catalog, warm .vsnap.br snapshot, portable manifest + exact-SHA256
					// AOT .wasm.br compilation, pe-stubs.json.br, and NT kernel init all in parallel.
					const previewCatalogPromise = cachedAppPreviewCatalog
						? Promise.resolve(cachedAppPreviewCatalog)
						: ensureAppPreviewCatalogWarmed();
					void getPeStubRegistry().catch(() => null);
					// one request for the manifest, the archive, the snapshot and the AOT modules
					// of this version (src/nt/appBundles.ts); the per-file fetches below answer
					// from it
					// the bundle holds this version alone: its manifest and a cut-down archive under
					// the URLs with #v=<key version>, read with bypassCache so the one-version
					// manifest never stands in for the full one in the session's manifest cache
					let bundleVersion = options?.versionId ?? installOsId ?? 'default';
					const bundleFetch: typeof fetch = (url, init) => fetchWithAppBundle(`${String(url)}#v=${bundleVersion}`, init);
					const bundleOpen = (async (): Promise<boolean> => {
						const directKey = `vapp-${appId}@${bundleVersion}`;
						if (await openAppBundle(directKey)) return true;
						if (!options?.versionId) {
							const idx = await loadAppBundleIndex().catch(() => null);
							const prefix = `vapp-${appId.toLowerCase()}@`;
							const matchedKey = idx?.bundles
								? Object.keys(idx.bundles).find((k) => k.toLowerCase().startsWith(prefix))
								: undefined;
							if (matchedKey && matchedKey !== directKey) {
								bundleVersion = matchedKey.slice(matchedKey.indexOf('@') + 1);
								if (await openAppBundle(matchedKey)) return true;
							}
						}
						return false;
					})();
					void bundleOpen.then((hit) => {
						if (!hit) void defaultAotWasmLoader.prefetchAotModulesParallel([appId]);
					});
					const warmSnapshotPromise =
						launchArgs.length === 0
							? Promise.all([previewCatalogPromise, bundleOpen.catch(() => false)])
									.then(async ([cat]) => {
										const previewEntry = lookupAppPreviewEntryFromCatalog(cat, [appId]);
										const snapshotUrl = previewEntry?.vsnapUrl ?? previewEntry?.snapshotUrl;
										if (!snapshotUrl) return null;
										return fetchWarmAppSnapshotCached(appId, snapshotUrl, abortController.signal);
									})
									.catch(() => null)
							: Promise.resolve(null);
					// Warm the portable manifest in parallel with kernel init, and immediately start
					// compiling exact-SHA256 AOT .wasm.br modules for the exe and companion DLLs.
					void bundleOpen
						.then((hit) => (hit ? null : fetchPortableAppManifest(appId, { signal: abortController.signal })))
						.then((manifest) => {
							if (!manifest) return;
							const ver = selectPortableAppVersion(manifest, installOsId, options?.versionId);
							const peSha256s = ver.files
								.filter((f) => f.role === 'exe' || f.role === 'dll')
								.map((f) => f.sha256)
								.filter(Boolean);
							if (peSha256s.length > 0) {
								void defaultAotWasmLoader.prefetchAotSha256sParallel(peSha256s);
							}
						})
						.catch(() => null);

					const vibeKernel = await getKernel();
					if (disposed) return;

					// the era's registry hives and ini files: launched from the menu before any desktop
					// session of the era had provisioned the prefix, a program ran with an empty registry
					// (no HKEY_CLASSES_ROOT, no MCI devices). Hives mount lazily, so after the first
					// download this costs 10 to 45 ms.
					if (resolvedCompatProfile) await provisionWindowsPrefix(resolvedCompatProfile, vibeKernel.fs).catch(() => {});
					if (disposed) return;

					const ntKernel = await initNtKernelForProfile(vibeKernel.fs, resolvedCompatProfile);
					if (disposed) return;

					const bundleHit = await bundleOpen;
					const installResult = await installPortableAppPackage(
						appId,
						installOsId,
						ntKernel.fs,
						ntKernel.registry,
						{
							versionId: options?.versionId,
							prefixPath: ntKernel.objectManager.prefix,
							signal: abortController.signal,
							...(bundleHit ? { fetchImpl: bundleFetch, bypassCache: true } : {}),
						},
					);
					if (disposed) return;

					// The win2k Internet Explorer manifest selects DW15.EXE (Dr. Watson) instead of IEXPLORE.EXE.
					// Redirect to the sibling IEXPLORE.EXE when present in the installed package directory.
					if (
						normalizedAppId === 'internet-explorer' &&
						basenameOf(installResult.entrypointWinPath).toLowerCase() === 'dw15.exe'
					) {
						const vfsDir = installResult.entrypointVfsPath.replace(/\/[^/]+$/, '');
						const winDir = installResult.entrypointWinPath.replace(/\\[^\\]+$/, '');
						const candidateVfs = `${vfsDir}/IEXPLORE.EXE`;
						try {
							const checkBytes = await ntKernel.fs.readFileBytes(candidateVfs);
							if (checkBytes.byteLength > 0) {
								installResult.entrypointVfsPath = candidateVfs;
								installResult.entrypointWinPath = `${winDir}\\IEXPLORE.EXE`;
							}
						} catch {
							// Leave original entrypoint if sibling IEXPLORE.EXE is absent.
						}
					}

					const exeBytes = await ntKernel.fs.readFileBytes(installResult.entrypointVfsPath);
					if (disposed) return;
					const extractedIcon = extractPePrimaryIconDataUrl(exeBytes, { size: 32 });
					if (extractedIcon) {
						extractedAppPeIconCache.set(normalizedAppId, extractedIcon);
						currentIcon = extractedIcon;
						win.setIcon(extractedIcon);
					}

					const exeBasename = basenameOf(installResult.entrypointWinPath) || `${appId}.exe`;
					const kind = detectPortableBinaryKind(exeBytes, exeBasename);

					// 16-bit DOS MZ / COM path: run in the in-process DOS HRT VGA console (accelerated by vibe-hot.wasm).
					if (kind === 'mz' || kind === 'com') {
						void ensureVibeHotLoaded();
						const { VibeDosMachine, MemoryDosFs } = await loadLegacyDosMachine();
						if (disposed) return;

						const dosFs = new MemoryDosFs();
						const driveCRoot = `${ntKernel.objectManager.prefix.replace(/\/+$/, '')}/drive_c/`;
						const dosEntries = await Promise.all(
							installResult.filesWritten.map(async (writtenPath) => {
								const rel = writtenPath.startsWith(driveCRoot)
									? writtenPath.slice(driveCRoot.length)
									: writtenPath.replace(/^\/+/, '');
								if (!rel) return null;
								try {
									const data = await ntKernel.fs.readFileBytes(writtenPath);
									return [rel, data] as const;
								} catch {
									// Skip unreadable auxiliary files.
									return null;
								}
							}),
						);
						for (const entry of dosEntries) {
							if (entry) dosFs.writeFile(entry[0], entry[1]);
						}
						if (disposed) return;

						const vm = new VibeDosMachine({ memoryMb: 16 });
						vm.mountDrive('C', dosFs);
						const launchArgStr = (options?.args ?? []).join(' ');
						const loaded = vm.runProgram(installResult.entrypointWinPath, launchArgStr);
						if (!loaded.ok) {
							throw new Error(
								`DOS loader failed for ${installResult.entrypointWinPath} (DOS error ${loaded.errorCode})`,
							);
						}

						processHandle = registerLiveWin32Process({
							imageName: exeBasename,
							windowTitle,
							workingSetBytes: 16 * 1024 * 1024,
							terminate: () => win.close(),
						});

						const dosWrap = document.createElement('div');
						dosWrap.style.width = '100%';
						dosWrap.style.height = '100%';
						dosWrap.style.display = 'flex';
						dosWrap.style.flexDirection = 'column';
						dosWrap.style.background = '#000000';

						const canvas = document.createElement('canvas');
						canvas.width = 720;
						canvas.height = 400;
						canvas.tabIndex = 0;
						canvas.style.flex = '1';
						canvas.style.minHeight = '0';
						canvas.style.width = '100%';
						canvas.style.height = '100%';
						canvas.style.objectFit = 'contain';
						canvas.style.imageRendering = 'pixelated';
						canvas.style.background = '#000000';
						canvas.style.outline = 'none';
						canvas.style.display = 'block';
						dosWrap.appendChild(canvas);
						stage.replaceChildren(dosWrap);
						canvas.focus();

						const ctx = canvas.getContext('2d');
						const onKeyDown = (ev: KeyboardEvent): void => {
							const mapped = domKeyToBiosKey(ev);
							if (!mapped) return;
							ev.preventDefault();
							ev.stopPropagation();
							vm.injectKey(mapped[0], mapped[1]);
						};
						const onPointerDown = (): void => {
							canvas.focus();
						};
						canvas.addEventListener('keydown', onKeyDown);
						canvas.addEventListener('pointerdown', onPointerDown);
						dosKeyCleanup = () => {
							canvas.removeEventListener('keydown', onKeyDown);
							canvas.removeEventListener('pointerdown', onPointerDown);
						};

						let exitBarShown = false;
						let pooledImgData: ImageData | null = null;
						let needsFullBlit = true;
						let lastBlinkMs = 0;
						const tickDos = (): void => {
							if (disposed) return;
							const stepRes = vm.stepFrame(40_000);
							if (document.hidden) {
								needsFullBlit = true;
							} else if (ctx) {
								const now = performance.now();
								const isTextMode = !vm.svga.isEnabled() && vm.vga.isTextMode();
								const textBlinkDue = isTextMode && now - lastBlinkMs >= 250;
								const screen = vm.getScreenSize();
								if (screen.width > 0 && screen.height > 0) {
									if (canvas.width !== screen.width || canvas.height !== screen.height) {
										canvas.width = screen.width;
										canvas.height = screen.height;
										pooledImgData = ctx.createImageData(screen.width, screen.height);
										needsFullBlit = true;
									} else if (!pooledImgData || pooledImgData.width !== screen.width || pooledImgData.height !== screen.height) {
										pooledImgData = ctx.createImageData(screen.width, screen.height);
										needsFullBlit = true;
									}
									const rendered = vm.renderDirtyFrame(pooledImgData.data, needsFullBlit, textBlinkDue);
									if (rendered) {
										const { frame, dirtyY0, dirtyY1 } = rendered;
										if (frame.width !== pooledImgData.width || frame.height !== pooledImgData.height) {
											canvas.width = frame.width;
											canvas.height = frame.height;
											pooledImgData = ctx.createImageData(frame.width, frame.height);
											pooledImgData.data.set(frame.rgba);
											ctx.putImageData(pooledImgData, 0, 0);
										} else {
											if (frame.rgba !== pooledImgData.data) pooledImgData.data.set(frame.rgba);
											const y0 = needsFullBlit ? 0 : Math.max(0, Math.min(frame.height, dirtyY0));
											const y1 = needsFullBlit ? frame.height : Math.max(y0, Math.min(frame.height, dirtyY1));
											if (y1 > y0) {
												ctx.putImageData(pooledImgData, 0, 0, 0, y0, frame.width, y1 - y0);
											}
										}
										needsFullBlit = false;
										lastBlinkMs = now;
										hideOverlay();
									} else if (textBlinkDue) {
										lastBlinkMs = now;
									}
								}
							}
							if (stepRes.terminated) {
								hideOverlay();
								if (!exitBarShown) {
									exitBarShown = true;
									const exitBar = document.createElement('div');
									exitBar.style.flexShrink = '0';
									exitBar.style.padding = '3px 8px';
									exitBar.style.background = '#1a1a1a';
									exitBar.style.color = '#c0c0c0';
									exitBar.style.borderTop = '1px solid #404040';
									exitBar.style.fontFamily = '"Consolas", "Lucida Console", monospace';
									exitBar.style.fontSize = '11px';
									exitBar.textContent = `[Program exited with code ${stepRes.exitCode}]`;
									dosWrap.appendChild(exitBar);
									win.setTitle(`Finished - ${windowMeta.title}`);
								}
								return;
							}
							dosRafId = requestAnimationFrame(tickDos);
						};
						dosRafId = requestAnimationFrame(tickDos);
						return;
					}

					if (kind === 'ne') {
						if (disposed) return;

						processHandle = registerLiveWin32Process({
							imageName: exeBasename,
							windowTitle,
							workingSetBytes: 8 * 1024 * 1024,
							terminate: () => win.close(),
						});

						renderer = new Win32HtmlRenderer(stage, {
							theme: 'win2k',
							winTheme: winThemeForProfile(resolvedCompatProfile),
							osProfile: resolvedCompatProfile,
							embedded: true,
							autoInjectStyles: true,
							enableAudio: false,
							onTitleChange: (title) => {
								if (!disposed && isCleanWin32Title(title)) {
									const clean = title.trim();
									win.setTitle(clean);
									processHandle?.updateTitle(clean);
								}
							},
						});
						const activeRenderer = renderer;

						const hostSync = createHostWindowSync(win, stage, () => renderer, {
							onAllWindowsClosed: closeImmediately,
						});
						hostSyncCleanup = () => hostSync.dispose();

						const launchArgStr = (options?.args ?? []).join(' ');
						// each Win16 program runs its message loop and painting on its own worker
						const win16Process = await startWin16Process(
							exeBytes,
							{ exeName: exeBasename, commandLine: launchArgStr },
							(msg) => {
								if (disposed) return;
								if (msg.type === 'window-tree') {
									hostSync.onWindowTree(msg.tree);
								}
								activeRenderer.handleWorkerMessage(msg);
								if (
									(msg.type === 'window-tree' &&
										msg.tree.windows.some((w) => w.visible && w.parentHwnd === 0)) ||
									msg.type === 'framebuffer'
								) {
									hideOverlay();
								}
								if (msg.type === 'exit') closeImmediately();
							},
						);
						if (disposed) {
							win16Process.stop();
							return;
						}
						activeRenderer.setHostMessageHandler((msg) => {
							if (disposed) return;
							win16Process.post(msg);
						});
						stage.addEventListener('pointerdown', () => {
							activeRenderer.focusPrimaryWindow();
						});
						const prevHostSyncCleanup = hostSyncCleanup;
						hostSyncCleanup = () => {
							win16Process.stop();
							prevHostSyncCleanup?.();
						};
						return;
					}

					// 32-bit PE32 or 64-bit PE32+ path: run in X86HleKernel + Win32HtmlRenderer.
					const lastBackslash = installResult.entrypointWinPath.lastIndexOf('\\');
					const cwdWin =
						lastBackslash > 2
							? installResult.entrypointWinPath.slice(0, lastBackslash)
							: 'C:\\';
					const cwdPosix = ntKernel.objectManager.windowsToPosix(cwdWin).replace(/\/+$/, '');

					const bundleFiles: Record<string, Uint8Array> = {
						[exeBasename]: exeBytes,
					};
					const dllVfsMap = new Map<string, string>();
					const dllPaths: Array<{ writtenPath: string; dllBase: string }> = [];
					for (const writtenPath of installResult.filesWritten) {
						if (!/\.(dll|bpl|ocx|fmt|drv|cpl|asi|flt|plg|wll|qts)$/i.test(writtenPath)) continue;
						const dllBase = basenameOf(writtenPath).toLowerCase();
						if (HLE_OVERRIDE_DLLS.has(dllBase)) continue;
						dllVfsMap.set(dllBase, writtenPath);
						dllPaths.push({ writtenPath, dllBase });
					}
					void bundleOpen.then((hit) => {
						if (!hit) void defaultAotWasmLoader.prefetchAotModulesParallel([exeBasename, ...dllPaths.map((d) => d.dllBase)]);
					});
					const readDllResults = await Promise.all(
						dllPaths.map(async ({ writtenPath }) => {
							try {
								const dllBytes = await ntKernel.fs.readFileBytes(writtenPath);
								const relKey = writtenPath.startsWith(`${cwdPosix}/`)
									? writtenPath.slice(cwdPosix.length + 1)
									: basenameOf(writtenPath);
								return [relKey, dllBytes] as const;
							} catch {
								// Ignore unreadable DLLs.
								return null;
							}
						}),
					);
					for (const item of readDllResults) {
						if (item) bundleFiles[item[0]] = item[1];
					}
					if (disposed) return;

					processHandle = registerLiveWin32Process({
						imageName: exeBasename,
						windowTitle,
						workingSetBytes: 32 * 1024 * 1024,
						terminate: () => win.close(),
					});

					renderer = new Win32HtmlRenderer(stage, {
						theme: 'win2k',
						winTheme: winThemeForProfile(resolvedCompatProfile),
						osProfile: resolvedCompatProfile,
						embedded: true,
						autoInjectStyles: true,
						enableAudio: true,
						onTitleChange: (title) => {
							if (!disposed && isCleanWin32Title(title)) {
								const clean = title.trim();
								win.setTitle(clean);
								processHandle?.updateTitle(clean);
							}
						},
						createSecondaryWindowHost: (snap, onUserClose) => {
							if (disposed) return null;
							return createSecondaryDesktopWindowHost(
								api,
								win,
								{ id: windowAppId, icon: currentIcon },
								'win2k',
								snap,
								onUserClose,
								resolvedCompatProfile,
							);
						},
					});

					stage.addEventListener('pointerdown', (ev) => {
						const target = ev.target as HTMLElement | null;
						if (target?.closest('.w32-window:not(.w32-embedded-primary), .w32-msgbox-backdrop')) {
							return;
						}
						renderer?.focusPrimaryWindow();
					});

					const hostSync = createHostWindowSync(win, stage, () => renderer, {
						onAllWindowsClosed: closeImmediately,
					});
					hostSyncCleanup = () => hostSync.dispose();

					const commandLine =
						launchArgs.length > 0
							? [quoteWinArg(installResult.entrypointWinPath), ...launchArgs.map(quoteWinArg)].join(' ')
							: quoteWinArg(installResult.entrypointWinPath);

					let revealedOnce = false;
					const treeSink = createCoalescedTreeSink(
						(tree) => {
							if (disposed || !renderer) return;
							renderer.renderWindowTree(tree);
							hostSync.onWindowTree(tree);
							const adopted = previewLayer.adoptWindowTree(tree);
							if (adopted.shouldDismiss) {
								hideOverlay();
							}
						},
						(tree) => {
							if (!revealedOnce && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								revealedOnce = true;
								return true;
							}
							return false;
						},
					);

					let delegatedToShell = false;
					const isShellLauncherStub = /^(control|write)\.exe$/i.test(exeBasename);

					const resolveVappDll = async (dllName: string): Promise<Uint8Array | null> => {
						const lower = basenameOf(dllName).toLowerCase();
						const localPath = dllVfsMap.get(lower) ?? dllVfsMap.get(`${lower}.dll`);
						if (localPath) {
							try {
								return await ntKernel.fs.readFileBytes(localPath);
							} catch {
								// Fall through to catalog.
							}
						}
						return tryLoadCatalogBinaryForProfile(ntKernel.fs, resolvedCompatProfile, dllName, abortController.signal);
					};

					// GUI programs run in their own worker, as in openEmulatedWin2kApp
					const vappExeBytes = bundleFiles[exeBasename];
					if (win32SessionWorkersEnabled() && vappExeBytes && peSubsystem(vappExeBytes) === 2) {
						let warmSnap: DecodedAppSnapshot | undefined;
						if (launchArgs.length === 0) {
							const snap = await Promise.resolve(warmSnapshotPromise).catch(() => null);
							if (
								snap &&
								snap.header.appId.toLowerCase() === appId.toLowerCase() &&
								snap.header.versionId.toLowerCase() === installResult.versionId.toLowerCase()
							) {
								warmSnap = snap;
							}
						}
						if (disposed || !renderer) return;
						const session = startWin32WorkerSession({
							api,
							win,
							renderer,
							hostSync,
							ntKernel,
							vibeFs: vibeKernel.fs as unknown as NtFsLike,
							compatProfile: resolvedCompatProfile,
							hiveProfile: resolvedCompatProfile,
							title: windowTitle,
							exeName: exeBasename,
							files: bundleFiles,
							commandLine,
							args: launchArgs,
							cwd: cwdWin,
							pid: processHandle.pid,
							snapshot: warmSnap,
							memoryMb: 64,
							maxMemoryMb: 192,
							resolveDllBytes: resolveVappDll,
							isShellLauncherStub,
							stderrChunks,
							sessionShutdown,
							isDisposed: () => disposed,
							pushTree: (tree) => treeSink.push(tree),
							dismissPreview: hideOverlay,
							previewLayer,
							closeImmediately,
							showError,
						});
						detachRenderer = session.detachRenderer;
						stepLoopHandle = { stop: session.stop, isRunning: () => true };
						return;
					}

					const wv2Host = createWin32WebView2Host(stage);
					const hleKernel = await createMainThreadHleKernel({
						kernel: ntKernel,
						commandLine,
						pid: processHandle.pid,
						compatProfile: resolvedCompatProfile,
						systemProvider: win32SystemProvider,
						webView2HostAdapter: wv2Host.adapter,
						memoryMb: 64,
						maxMemoryMb: 192,
						resolveDllBytes: async (dllName) => {
							const lower = basenameOf(dllName).toLowerCase();
							const localPath = dllVfsMap.get(lower) ?? dllVfsMap.get(`${lower}.dll`);
							if (localPath) {
								try {
									return await ntKernel.fs.readFileBytes(localPath);
								} catch {
									// Fall through to catalog.
								}
							}
							return tryLoadCatalogBinaryForProfile(
								ntKernel.fs,
								resolvedCompatProfile,
								dllName,
								abortController.signal,
							);
						},
						netTransport: createFetchWinNetTransport((url, init) =>
							stompFetch(url, init as Parameters<typeof stompFetch>[1]),
						),
						callbacks: {
							onStderr: (text) => {
								if (stderrChunks.length < 64) stderrChunks.push(text);
							},
							onShutdown: (flags) => {
								if (!disposed) sessionShutdown?.(flags);
							},
							onWindowTreeUpdate: (tree) => {
								if (disposed || !renderer) return;
								treeSink.push(tree);
							},
							onFramebufferUpdate: (hwnd, width, height, rgba) => {
								if (disposed || !renderer) return;
								renderer.updateFramebuffer(hwnd, width, height, rgba);
								if (previewLayer.shouldDismissOnFramebuffer(hwnd, width, height, rgba)) {
									hideOverlay();
								}
							},
							onMessageBox: (event) => {
								if (!disposed) {
									hideOverlay();
									openWin32MessageBox(api, event, win);
								}
								return 1;
							},
							onOpenHelp: ({ helpFile, command }) => {
								if (!disposed) {
									openWin32HtmlHelp(api, helpFile, command);
								}
							},
							onFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32FileDialog(ntKernel, req);
							},
							onFontDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32FontDialog(api, req, win, resolvedCompatProfile);
							},
							onColorDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32ColorDialog(api, req, win, resolvedCompatProfile);
							},
							onShellExecute: (req) => {
								if (disposed) return false;
								const ok = handleWin32ShellExecute(api, req, resolvedCompatProfile, abortController.signal);
								if (ok) {
									delegatedToShell = true;
									if (isShellLauncherStub && !hostSync.sawPrimaryWindow()) {
										// Launcher stubs like control.exe set a 10s WM_TIMER before exiting with code 1.
										// Close the stub window immediately once delegation succeeds.
										queueMicrotask(() => closeImmediately());
									}
								}
								return ok;
							},
							onRunFileDialog: (req) => {
								if (disposed) return Promise.resolve(null);
								return openWin32RunDialog(api, ntKernel, req, win, resolvedCompatProfile);
							},
							onBrowseFolder: (req) => {
								if (disposed) return Promise.resolve(null);
								return handleWin32BrowseFolder(ntKernel, req);
							},
							onAudioPcm: (packet) => {
								if (disposed || !renderer) return;
								renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
							},
							onExit: (exitCode, reason) => {
								if (disposed) return;
								if (
									isConsoleApp ||
									(delegatedToShell && !hostSync.sawPrimaryWindow()) ||
									(exitCode === 0 && (hostSync.sawPrimaryWindow() || reason === 'post-quit'))
								) {
									closeImmediately();
								}
							},
						},
					});

					await hleKernel.loadBundle({
						exeName: exeBasename,
						files: bundleFiles,
						args: launchArgs.length > 0 ? launchArgs : undefined,
						cwd: cwdWin,
					});
					if (disposed || !renderer) return;

					// Fast path: restore pre-warmed .vsnap.br memory/heap/UI/bitmap snapshot if available
					// (falls back cleanly to cold boot if absent or incompatible).
					let restoredFromSnapshot = false;
					if (launchArgs.length === 0 && !hleKernel.is64Bit) {
						try {
							const warmSnap = await warmSnapshotPromise;
							if (
								warmSnap &&
								!disposed &&
								warmSnap.header.appId.toLowerCase() === appId.toLowerCase() &&
								warmSnap.header.versionId.toLowerCase() === installResult.versionId.toLowerCase()
							) {
								restoreAppSnapshot(hleKernel, warmSnap);
								restoredFromSnapshot = true;
								if (previewLayer.archetype !== 'notepadpp') {
									hideOverlay();
								}
							}
						} catch {
							// Graceful fallback to cold boot if snapshot is missing or incompatible.
						}
					}
					if (disposed || !renderer) return;
					if (exeBasename.toLowerCase() === 'robloxstudiobeta.exe') {
						enableStudioDefaultDockLayoutFlags(hleKernel.mem);
						enableStudioLocalCoreScriptsFlag(hleKernel.mem);
					}

					isConsoleApp = !restoredFromSnapshot && hleKernel.loadedImage?.info.subsystem === 3;
					const promoteToGui = (tree?: ReturnType<X86HleKernel['getWindowTreeSnapshot']>): void => {
						if (!isConsoleApp || !renderer) return;
						isConsoleApp = false;
						if (conhostView) {
							conhostView.dispose();
							conhostView = null;
						}
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						const snap = tree ?? hleKernel.getWindowTreeSnapshot();
						renderer.renderWindowTree(snap);
						hostSync.onWindowTree(snap);
						hideOverlay();
						renderer.focusPrimaryWindow();
					};

					if (isConsoleApp) {
						const resolvedConsoleStyle: 'classic' | 'win11-terminal' =
							win.content.closest('.kd-profile-win11') ? 'win11-terminal' : 'classic';
						conhostView = mountWin32ConhostView({
							hostEl: stage,
							win,
							hleKernel,
							style: resolvedConsoleStyle,
							initialTitle: windowTitle,
							onTitleChange: (title) => processHandle?.updateTitle(title),
						});
						hideOverlay();
						detachRenderer = () => {
							conhostView?.dispose();
							conhostView = null;
						};
						const prevOnTree = hleKernel.win32.callbacks.onWindowTreeUpdate;
						hleKernel.win32.callbacks.onWindowTreeUpdate = (tree) => {
							if (isConsoleApp && tree.windows.some((w) => w.visible && w.parentHwnd === 0)) {
								promoteToGui(tree);
								return;
							}
							prevOnTree?.(tree);
						};
					} else {
						detachRenderer = renderer.attachToKernel(hleKernel);
						hostSync.attachKernel(hleKernel);
						hostSync.onWindowTree(hleKernel.getWindowTreeSnapshot());
						renderer.focusPrimaryWindow();
					}

					stepLoopHandle = hleKernel.stepLoop({
						maxInstructionsPerFrame: 8_000_000,
						maxWallMs: 14,
						frameIntervalMs: 16,
						onExit: (result: X86HleRunResult) => {
							if (disposed) return;
							if (
								isConsoleApp ||
								(delegatedToShell && !hostSync.sawPrimaryWindow()) ||
								(result.exitCode === 0 && hostSync.sawPrimaryWindow())
							) {
								closeImmediately();
								return;
							}
							// Windows says nothing when a program exits 0 without opening a window
							// (twunk_32.exe with no arguments, setup stubs, single-instance handoffs);
							// the console keeps the instruction count for anyone chasing an early bail.
							if (result.exitCode === 0 && !result.stderr.trim()) {
								console.info('[win32] %s exited 0 without a window after %d instructions', exeBasename, result.instructions);
								closeImmediately();
								return;
							}
							const extra = result.stderr.trim() || result.stdout.trim();
							const msg = extra
								? `${exeBasename} exited with code ${result.exitCode}\n\n${extra}`
								: `${exeBasename} exited with code ${result.exitCode} after ${result.instructions} instructions.`;
							showError(`${windowTitle} exited`, new Error(msg));
						},
						onError: (err: unknown) => {
							if (disposed || isAbortError(err)) return;
							showError(`Win32 runtime error in ${exeBasename}`, err);
						},
					});
				} catch (err) {
					if (disposed || isAbortError(err)) return;
					showError(`Failed to launch ${windowTitle}`, err);
				}
			};

			void boot();

			return () => {
				disposed = true;
				abortController.abort();
				stopRuntime();
			};
		},
	});
}

const CATALOG_QUICK_LAUNCH: ReadonlyArray<{
	label: string;
	appId: string;
	osId: string;
	versionId?: string;
	launchCommand?: string;
}> = [
	{ label: 'Solitaire', appId: 'sol', osId: 'winxp', versionId: 'winxp', launchCommand: 'sol.exe' },
	{ label: 'Minesweeper', appId: 'winmine', osId: 'winxp', versionId: 'winxp', launchCommand: 'winmine.exe' },
	{ label: '3D Pinball', appId: 'pinball', osId: 'winxp', versionId: 'winxp', launchCommand: 'pinball.exe' },
	{ label: 'SkiFree', appId: 'skifree', osId: 'win31', versionId: 'win32-freeware' },
	{ label: 'Hover!', appId: 'hover', osId: 'win95', versionId: 'win95' },
	{ label: 'Doom', appId: 'game-doom-win32', osId: 'win95', launchCommand: 'doom.exe' },
	{ label: 'Cave Story', appId: 'cavestory', osId: 'win2k', versionId: 'win2k' },
	{ label: 'Freeciv', appId: 'freeciv', osId: 'win2k', versionId: 'win2k-2.1.11' },
	{ label: 'NetHack', appId: 'nethack', osId: 'win2k', versionId: 'win2k' },
	{ label: 'Notepad++', appId: 'notepadpp', osId: 'win2k', versionId: 'win2k' },
	{ label: 'GIMP 2.0', appId: 'gimp', osId: 'win2k', versionId: 'win2k-2.0' },
	{ label: 'Blender 2.04', appId: 'blender', osId: 'win2k', versionId: 'win2k-2.04' },
	{ label: 'Audacity', appId: 'audacity', osId: 'win2k', versionId: 'win2k' },
	{ label: 'VLC', appId: 'vlc', osId: 'win2k', versionId: 'win2k' },
	{ label: 'Winamp', appId: 'winamp', osId: 'win2k', versionId: 'win2k' },
	{ label: 'WinRAR', appId: 'winrar', osId: 'win7', versionId: 'win7' },
	{ label: 'Everything', appId: 'everything', osId: 'win7', versionId: 'win7' },
	{ label: 'Foxit Reader', appId: 'foxit', osId: 'win7', versionId: 'win7' },
	{ label: 'Dev-C++', appId: 'dev-cpp', osId: 'win2k', versionId: 'win2k' },
	{ label: 'RetroZilla', appId: 'retrozilla', osId: 'win2k', versionId: 'win2k' },
	{ label: 'Supermium', appId: 'winxp-supermium', osId: 'winxp', launchCommand: 'supermium.exe' },
	{ label: 'COMMAND.COM', appId: 'dos-shell', osId: 'msdos', versionId: 'msdos' },
];

function formatBytesShort(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function getPortableAppPreviewMetadata(
	appId: string,
): Promise<AppPreviewCatalogEntry | null> {
	const catalog = cachedAppPreviewCatalog ?? (await ensureAppPreviewCatalogWarmed());
	return lookupAppPreviewEntryFromCatalog(catalog, [appId]);
}

export function openPortableAppCatalog(
	api: DesktopAPI,
	options?: { compatProfile?: Win32CompatProfile; initialFolder?: string; preferredOsId?: string },
): DesktopWindow {
	const activeOsId = (options?.preferredOsId ?? options?.compatProfile)?.trim().toLowerCase();
	const osRankMap = new Map<string, number>();
	if (activeOsId) {
		osRankMap.set(activeOsId, 0);
		const chain = getOsFallbackChain(activeOsId);
		for (let i = 0; i < chain.length; i++) {
			if (!osRankMap.has(chain[i])) {
				osRankMap.set(chain[i], i + 1);
			}
		}
	}
	const rankForItem = (item: PortableStartMenuItem): number => {
		if (osRankMap.size === 0) return 0;
		return osRankMap.get(item.osId.toLowerCase()) ?? osRankMap.size + 1;
	};
	return api.openWindow({
		title: 'Windows App & Games Catalog',
		appId: 'portable-windows-catalog',
		icon: iconUrl('categories/24/applications-system.png'),
		width: 960,
		height: 620,
		minWidth: 600,
		minHeight: 400,
		resizable: true,
		render: (win: DesktopWindow) => {
			const root = document.createElement('div');
			root.className = 'vo-app-root vo-portable-catalog';
			root.style.display = 'flex';
			root.style.flexDirection = 'column';
			root.style.width = '100%';
			root.style.height = '100%';
			root.style.background = '#f3f4f6';
			root.style.color = '#111827';
			root.style.fontFamily = '"Tahoma", "Segoe UI", "Noto Sans", sans-serif';
			root.style.fontSize = '12px';

			const header = document.createElement('div');
			header.style.display = 'flex';
			header.style.flexDirection = 'column';
			header.style.gap = '6px';
			header.style.padding = '10px 12px';
			header.style.background = '#1f2937';
			header.style.color = '#f9fafb';
			header.style.borderBottom = '1px solid #374151';

			const topRow = document.createElement('div');
			topRow.style.display = 'flex';
			topRow.style.alignItems = 'center';
			topRow.style.justifyContent = 'space-between';
			topRow.style.gap = '10px';

			const heading = document.createElement('div');
			heading.style.fontWeight = '700';
			heading.style.fontSize = '13px';
			heading.textContent = 'Windows App & Games Catalog';

			const searchInput = document.createElement('input');
			searchInput.type = 'search';
			searchInput.placeholder = 'Search apps, OS, category, or executable...';
			searchInput.style.width = '280px';
			searchInput.style.padding = '4px 8px';
			searchInput.style.borderRadius = '4px';
			searchInput.style.border = '1px solid #4b5563';
			searchInput.style.background = '#111827';
			searchInput.style.color = '#f9fafb';
			searchInput.style.fontSize = '12px';

			topRow.append(heading, searchInput);

			const quickBar = document.createElement('div');
			quickBar.style.display = 'flex';
			quickBar.style.flexWrap = 'wrap';
			quickBar.style.gap = '5px';
			for (const entry of CATALOG_QUICK_LAUNCH) {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.textContent = entry.label;
				btn.style.padding = '3px 8px';
				btn.style.border = '1px solid #4b5563';
				btn.style.borderRadius = '3px';
				btn.style.background = '#374151';
				btn.style.color = '#f9fafb';
				btn.style.cursor = 'pointer';
				btn.style.fontSize = '11px';
				const warmQuickEntry = (): void => {
					if (entry.launchCommand) return;
					void prefetchAppRuntimeBundle(entry.appId, {
						osId: entry.osId,
						versionId: entry.versionId,
						compatProfile: options?.compatProfile,
					});
				};
				btn.addEventListener('pointerenter', warmQuickEntry, { passive: true });
				btn.addEventListener('focus', warmQuickEntry, { passive: true });
				btn.addEventListener('click', () => {
					if (entry.launchCommand) {
						launchWin32Command(api, entry.launchCommand, '', options?.compatProfile);
						return;
					}
					openPortableVapp(api, entry.appId, {
						osId: entry.osId,
						versionId: entry.versionId,
						compatProfile: options?.compatProfile,
						title: entry.label,
					});
				});
				quickBar.append(btn);
			}
			header.append(topRow, quickBar);

			const body = document.createElement('div');
			body.style.flex = '1';
			body.style.display = 'flex';
			body.style.minHeight = '0';
			body.style.overflow = 'hidden';

			const sidebar = document.createElement('div');
			sidebar.style.width = '250px';
			sidebar.style.flexShrink = '0';
			sidebar.style.overflowY = 'auto';
			sidebar.style.background = '#e5e7eb';
			sidebar.style.borderRight = '1px solid #d1d5db';
			sidebar.style.padding = '6px';

			const mainPane = document.createElement('div');
			mainPane.style.flex = '1';
			mainPane.style.overflowY = 'auto';
			mainPane.style.padding = '10px 12px';

			const statusLine = document.createElement('div');
			statusLine.style.padding = '16px';
			statusLine.style.color = '#4b5563';
			statusLine.textContent = 'Loading portable app index...';
			mainPane.append(statusLine);

			body.append(sidebar, mainPane);
			root.append(header, body);
			win.content.replaceChildren(root);

			let disposed = false;
			let selectedPathKey = options?.initialFolder ?? '';
			const expandedFolders = new Set<string>(['']);
			let treeRoot: PortableStartMenuFolder | null = null;
			let allItems: PortableStartMenuItem[] = [];
			let previewCatalog: AppPreviewCatalog | null = null;
			void fetchAppPreviewCatalog().then((cat) => {
				if (disposed || !cat) return;
				previewCatalog = cat;
				if (treeRoot) renderItems();
			});

			const collectItems = (node: PortableStartMenuFolder, out: PortableStartMenuItem[]): void => {
				out.push(...node.items);
				for (const child of node.folders) {
					collectItems(child, out);
				}
			};

			const collectUniqueItems = (node: PortableStartMenuFolder): PortableStartMenuItem[] => {
				const raw: PortableStartMenuItem[] = [];
				collectItems(node, raw);
				const byAppId = new Map<string, PortableStartMenuItem>();
				for (const it of raw) {
					const key = it.appId.toLowerCase();
					const prev = byAppId.get(key);
					if (!prev || rankForItem(it) < rankForItem(prev)) {
						byAppId.set(key, it);
					}
				}
				return [...byAppId.values()];
			};

			const findFolderByKey = (
				node: PortableStartMenuFolder,
				key: string,
			): PortableStartMenuFolder | null => {
				if (node.path.join(' / ').toLowerCase() === key.toLowerCase()) return node;
				for (const child of node.folders) {
					const found = findFolderByKey(child, key);
					if (found) return found;
				}
				return null;
			};

			const renderItems = (): void => {
				if (!treeRoot) return;
				const q = searchInput.value.trim().toLowerCase();
				let items: PortableStartMenuItem[];
				let breadcrumb = 'All Apps & Games';
				if (q) {
					items = allItems.filter(
						(item) =>
							item.displayName.toLowerCase().includes(q) ||
							item.appId.toLowerCase().includes(q) ||
							item.osName.toLowerCase().includes(q) ||
							item.category.toLowerCase().includes(q) ||
							item.entrypoint.toLowerCase().includes(q) ||
							item.versionLabel.toLowerCase().includes(q),
					);
					breadcrumb = `Search results for "${searchInput.value.trim()}" (${items.length})`;
				} else {
					const activeFolder = findFolderByKey(treeRoot, selectedPathKey) ?? treeRoot;
					items =
						activeFolder.path.length === 0
							? allItems
							: collectUniqueItems(activeFolder);
					breadcrumb =
						activeFolder.path.length > 0
							? `${activeFolder.path.join(' > ')} (${items.length})`
							: `All Apps & Games (${items.length})`;
				}
				if (osRankMap.size > 0) {
					items = [...items].sort((a, b) => {
						const ra = rankForItem(a);
						const rb = rankForItem(b);
						if (ra !== rb) return ra - rb;
						const byName = a.displayName.localeCompare(b.displayName);
						if (byName !== 0) return byName;
						return a.versionLabel.localeCompare(b.versionLabel);
					});
				}

				mainPane.replaceChildren();
				const crumbEl = document.createElement('div');
				crumbEl.style.fontWeight = '700';
				crumbEl.style.marginBottom = '8px';
				crumbEl.style.color = '#1f2937';
				crumbEl.textContent = breadcrumb;
				mainPane.append(crumbEl);

				if (items.length === 0) {
					const empty = document.createElement('div');
					empty.style.color = '#6b7280';
					empty.textContent = 'No matching portable applications.';
					mainPane.append(empty);
					return;
				}

				const list = document.createElement('div');
				list.style.display = 'grid';
				list.style.gridTemplateColumns = 'repeat(auto-fill, minmax(260px, 1fr))';
				list.style.gap = '8px';

				for (const item of items) {
					const card = document.createElement('div');
					card.style.display = 'flex';
					card.style.flexDirection = 'column';
					card.style.justifyContent = 'space-between';
					card.style.gap = '6px';
					card.style.padding = '8px 10px';
					card.style.background = '#ffffff';
					card.style.border = '1px solid #d1d5db';
					card.style.borderRadius = '4px';

					const top = document.createElement('div');
					top.style.display = 'flex';
					top.style.justifyContent = 'space-between';
					top.style.alignItems = 'flex-start';
					top.style.gap = '6px';

					const nameWrap = document.createElement('div');
					const nameEl = document.createElement('div');
					nameEl.style.fontWeight = '700';
					nameEl.style.fontSize = '12px';
					nameEl.textContent = `${item.displayName}${item.versionLabel && item.versionLabel !== item.osName ? ` (${item.versionLabel})` : ''}`;

					const metaEl = document.createElement('div');
					metaEl.style.fontSize = '11px';
					metaEl.style.color = '#4b5563';
					metaEl.textContent = `${item.osName} | ${item.entrypoint} | ${item.arch.toUpperCase()}`;

					nameWrap.append(nameEl, metaEl);

					const badge = document.createElement('span');
					badge.style.fontSize = '10px';
					badge.style.padding = '2px 5px';
					badge.style.borderRadius = '3px';
					badge.style.background = item.arch === 'mz' ? '#fef3c7' : item.arch === 'x64' ? '#dbeafe' : '#e0e7ff';
					badge.style.color = '#1e3a8a';
					badge.style.whiteSpace = 'nowrap';
					badge.textContent = item.arch.toUpperCase();

					const preview = previewCatalog?.entries?.[item.appId.toLowerCase()];
					card.append(
						createWin32CatalogThumbNode({
							appId: item.appId,
							displayName: item.displayName,
							preview,
						}),
					);

					const badgeWrap = document.createElement('div');
					badgeWrap.style.display = 'flex';
					badgeWrap.style.gap = '4px';
					badgeWrap.style.alignItems = 'center';

					if (preview?.vsnapUrl || preview?.snapshotUrl) {
						const warmBadge = document.createElement('span');
						warmBadge.style.fontSize = '10px';
						warmBadge.style.padding = '2px 5px';
						warmBadge.style.borderRadius = '3px';
						warmBadge.style.background = '#dcfce7';
						warmBadge.style.color = '#166534';
						warmBadge.style.whiteSpace = 'nowrap';
						warmBadge.textContent = 'FAST';
						warmBadge.title = 'Pre-warmed memory/UI snapshot available';
						badgeWrap.append(warmBadge);
					}
					badgeWrap.append(badge);

					top.append(nameWrap, badgeWrap);

					const footer = document.createElement('div');
					footer.style.display = 'flex';
					footer.style.justifyContent = 'space-between';
					footer.style.alignItems = 'center';
					footer.style.gap = '6px';

					const statsEl = document.createElement('div');
					statsEl.style.fontSize = '10px';
					statsEl.style.color = '#6b7280';
					statsEl.textContent = `${item.fileCount} files, ${formatBytesShort(item.rawBytes)}`;

					const launchBtn = document.createElement('button');
					launchBtn.type = 'button';
					launchBtn.textContent = 'Launch';
					launchBtn.style.padding = '3px 10px';
					launchBtn.style.border = '1px solid #2563eb';
					launchBtn.style.borderRadius = '3px';
					launchBtn.style.background = '#2563eb';
					launchBtn.style.color = '#ffffff';
					launchBtn.style.cursor = 'pointer';
					launchBtn.style.fontSize = '11px';
					const warmCardItem = (): void => {
						if (item.launchCommand) return;
						void prefetchAppRuntimeBundle(item.appId, {
							osId: item.osId,
							versionId: item.versionId,
							compatProfile: options?.compatProfile,
						});
					};
					card.addEventListener('pointerenter', warmCardItem, { passive: true });
					launchBtn.addEventListener('focus', warmCardItem, { passive: true });
					launchBtn.addEventListener('click', () => {
						if (item.launchCommand) {
							launchWin32Command(api, item.launchCommand, '', options?.compatProfile);
							return;
						}
						openPortableVapp(api, item.appId, {
							osId: item.osId,
							versionId: item.versionId,
							compatProfile: options?.compatProfile,
							title: `${item.displayName} (${item.versionLabel || item.osName})`,
						});
					});

					footer.append(statsEl, launchBtn);
					card.append(top, footer);
					list.append(card);
				}

				mainPane.append(list);
			};

			const renderTree = (): void => {
				if (!treeRoot) return;
				sidebar.replaceChildren();

				const renderNode = (node: PortableStartMenuFolder, depth: number): void => {
					const key = node.path.join(' / ');
					const hasChildren = node.folders.length > 0;
					const expanded = expandedFolders.has(key);
					const isSelected = selectedPathKey === key && !searchInput.value.trim();

					const row = document.createElement('button');
					row.type = 'button';
					row.style.display = 'flex';
					row.style.alignItems = 'center';
					row.style.justifyContent = 'space-between';
					row.style.width = '100%';
					row.style.textAlign = 'left';
					row.style.padding = `4px 6px 4px ${6 + depth * 12}px`;
					row.style.border = 'none';
					row.style.borderRadius = '3px';
					row.style.background = isSelected ? '#2563eb' : 'transparent';
					row.style.color = isSelected ? '#ffffff' : '#111827';
					row.style.cursor = 'pointer';
					row.style.fontSize = '11px';

					const label = document.createElement('span');
					label.style.overflow = 'hidden';
					label.style.textOverflow = 'ellipsis';
					label.style.whiteSpace = 'nowrap';
					const twisty = hasChildren ? (expanded ? 'v ' : '> ') : '  ';
					label.textContent = `${twisty}${depth === 0 ? 'All OS Editions' : node.name}`;

					const count = document.createElement('span');
					count.style.fontSize = '10px';
					count.style.opacity = '0.75';
					count.textContent = String(node.totalItems);

					row.append(label, count);
					row.addEventListener('click', () => {
						if (hasChildren) {
							if (expanded && selectedPathKey === key) {
								expandedFolders.delete(key);
							} else {
								expandedFolders.add(key);
							}
						}
						selectedPathKey = key;
						if (searchInput.value) searchInput.value = '';
						renderTree();
						renderItems();
					});
					sidebar.append(row);

					if (hasChildren && expanded) {
						for (const child of node.folders) {
							renderNode(child, depth + 1);
						}
					}
				};

				renderNode(treeRoot, 0);
			};

			searchInput.addEventListener('input', () => {
				renderItems();
			});

			void (async () => {
				try {
					const tree = await getPortableStartMenuTree();
					if (disposed) return;
					treeRoot = tree;
					allItems = collectUniqueItems(tree);
					heading.textContent = `Windows App & Games Catalog (${allItems.length} Apps & Games)`;
					win.setTitle(`Windows App & Games Catalog (${allItems.length})`);
					if (selectedPathKey) {
						const matched = findFolderByKey(tree, selectedPathKey);
						if (matched) {
							selectedPathKey = matched.path.join(' / ');
							for (let i = 1; i < matched.path.length; i++) {
								expandedFolders.add(matched.path.slice(0, i).join(' / '));
							}
						}
					}
					renderTree();
					renderItems();
					// Seed the full index into rootfs in the background for offline / CLI inspection.
					void getKernel()
						.then((k) => seedPortableAppIndexToRootfs(k.fs))
						.catch(() => {});
				} catch (err) {
					if (disposed) return;
					statusLine.style.color = '#991b1b';
					statusLine.textContent = `Failed to load portable app catalog: ${err instanceof Error ? err.message : String(err)}`;
				}
			})();

			return () => {
				disposed = true;
			};
		},
	});
}

export interface WinCe100NetStats {
	txBytes: number;
	rxBytes: number;
	txPackets: number;
	rxPackets: number;
	connected: boolean;
	backend: 'wisp';
	relayUrl: string;
	lastError: string | null;
}

export interface WinCe100ViewportCallbacks {
	onStatus?: (msg: string) => void;
	onError?: (err: string) => void;
	onSize?: (w: number, h: number) => void;
	onNetActivity?: (dir: 'tx' | 'rx') => void;
	onNetStats?: (stats: WinCe100NetStats) => void;
	initialCableConnected?: boolean;
	getRelayUrl?: () => string;
}

export interface WinCe100PerfStats {
	paintedFrames: number;
	hostFps: number;
	instructions: number;
	memoryMb: number;
	processes: Array<{
		pid: number;
		imageName: string;
		windowTitle: string;
		workingSetBytes: number;
		cpuMs: number;
		state: 'RUN' | 'IDLE';
	}>;
}

export interface WinCe100ViewportHandle {
	stop: () => void;
	focus: () => void;
	setCableConnected: (connected: boolean) => void;
	getNetStats: () => WinCe100NetStats;
	getPerfStats: () => WinCe100PerfStats;
}

/**
 * Mounts the real Windows CE 1.0 Pegasus PE32 binaries (shell32.exe + filesys.exe
 * + coredll.dll + wceobstr.dat) inside a vibeBox VM viewport container so CE 1.0
 * runs with the full VM chrome (menu bar, status bar, Manager Running state).
 */
export function mountWinCe100InViewport(
	container: HTMLElement,
	callbacks: WinCe100ViewportCallbacks = {},
): WinCe100ViewportHandle {
	const outer = document.createElement('div');
	outer.className = 'wince100-viewport-outer';
	outer.style.position = 'relative';
	outer.style.width = '100%';
	outer.style.height = '100%';
	outer.style.overflow = 'hidden';
	outer.style.display = 'flex';
	outer.style.alignItems = 'center';
	outer.style.justifyContent = 'center';
	outer.style.background = '#000';

	const stage = document.createElement('div');
	stage.className = 'wince100-viewport-stage';
	stage.dataset.scaledViewport = '1';
	stage.style.imageRendering = 'pixelated';
	(stage.style as any).webkitFontSmoothing = 'none';
	(stage.style as any).fontSmooth = 'never';
	stage.style.textRendering = 'optimizeSpeed';
	stage.style.position = 'relative';
	stage.style.width = '480px';
	stage.style.height = '240px';
	stage.style.flex = '0 0 auto';
	stage.style.overflow = 'hidden';
	stage.style.background = '#008080';
	stage.style.transformOrigin = 'center center';
	outer.appendChild(stage);
	container.replaceChildren(outer);

	let logicalW = 480;
	let logicalH = 240;
	let paintedFrames = 0;
	let lastPerfSampleAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
	let lastPerfSampleFrames = 0;
	let lastHostFps = 0;
	let renderer: Win32HtmlRenderer | null = null;
	const applyStageScale = (): void => {
		const cw = outer.clientWidth || outer.getBoundingClientRect().width;
		const ch = outer.clientHeight || outer.getBoundingClientRect().height;
		stage.style.width = `${logicalW}px`;
		stage.style.height = `${logicalH}px`;
		if (cw > 0 && ch > 0) {
			const scale = Math.max(0.25, Math.min(cw / logicalW, ch / logicalH));
			stage.style.transform = `scale(${scale})`;
		} else {
			stage.style.transform = 'none';
		}
		renderer?.invalidateRectCache();
	};
	applyStageScale();
	const resizeObserver =
		typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => applyStageScale()) : null;
	resizeObserver?.observe(outer);

	let disposed = false;
	renderer = new Win32HtmlRenderer(stage, {
		theme: 'win2k',
		winTheme: winThemeForProfile('win95'),
		osProfile: 'win95',
		embedded: true,
		// CE 1.0 shell32.exe subclasses SysListView32 and draws wallpaper + icons via GDI.
		preferGdiListView: true,
		autoInjectStyles: true,
		enableAudio: true,
	});
	let shellKernel: X86HleKernel | null = null;
	let filesysKernel: X86HleKernel | null = null;
	let shellLoop: X86HleStepLoopHandle | null = null;
	let filesysLoop: X86HleStepLoopHandle | null = null;
	let nextChildPid = 1203;
	const childRuns: Array<{ loop: X86HleStepLoopHandle | null; kernel: X86HleKernel }> = [];
	let detachRenderer: (() => void) | null = null;
	let lastW = 0;
	let lastH = 0;
	let cableConnected = callbacks.initialCableConnected ?? true;
	let txBytes = 0;
	let rxBytes = 0;
	let txPackets = 0;
	let rxPackets = 0;
	let netLastError: string | null = null;
	const activeStreams = new Set<WinNetStream>();

	const resolveRelayUrl = (): string => {
		try {
			return (callbacks.getRelayUrl ? callbacks.getRelayUrl() : getRelayUrl()) || '';
		} catch {
			return '';
		}
	};

	const getNetStats = (): WinCe100NetStats => ({
		txBytes,
		rxBytes,
		txPackets,
		rxPackets,
		connected: cableConnected,
		backend: 'wisp',
		relayUrl: resolveRelayUrl(),
		lastError: netLastError,
	});

	const emitNetStats = (): void => {
		callbacks.onNetStats?.(getNetStats());
	};

	const setCableConnected = (connected: boolean): void => {
		cableConnected = connected;
		if (connected) {
			netLastError = null;
		} else {
			for (const stream of activeStreams) {
				try {
					stream.close();
				} catch {
					// Ignore close errors on already-closed streams.
				}
			}
			activeStreams.clear();
		}
		emitNetStats();
	};

	const baseNetTransport = createFetchWinNetTransport((url, init) =>
		stompFetch(url, init as Parameters<typeof stompFetch>[1]),
	);
	const baseStreamOpener = baseNetTransport.openStream ?? defaultWinNetStreamOpener();
	const netTransport: WinNetTransport = {
		async fetch(url, init) {
			if (!cableConnected) {
				netLastError = 'Network cable disconnected';
				emitNetStats();
				throw new Error('Network cable disconnected');
			}
			const reqBytes = init?.body ? init.body.byteLength : 0;
			txPackets += 1;
			txBytes += reqBytes;
			callbacks.onNetActivity?.('tx');
			emitNetStats();
			try {
				const res = await baseNetTransport.fetch(url, init);
				rxPackets += 1;
				rxBytes += res.body.byteLength;
				netLastError = null;
				callbacks.onNetActivity?.('rx');
				emitNetStats();
				return res;
			} catch (err) {
				netLastError = err instanceof Error ? err.message : String(err);
				emitNetStats();
				throw err;
			}
		},
		...(baseStreamOpener
			? {
					openStream(host: string, port: number, kind: 'tcp' | 'udp'): WinNetStream {
						if (!cableConnected) {
							netLastError = 'Network cable disconnected';
							emitNetStats();
							throw new Error('Network cable disconnected');
						}
						const inner = baseStreamOpener(host, port, kind);
						const wrapped: WinNetStream = {
							get kind() { return inner.kind; },
							get host() { return inner.host; },
							get port() { return inner.port; },
							get available() { return inner.available; },
							get closed() { return inner.closed || !cableConnected; },
							get closeReason() { return inner.closeReason; },
							get established() { return inner.established; },
							get bufferedAmount() { return inner.bufferedAmount; },
							get onReadable() { return inner.onReadable; },
							set onReadable(cb) { inner.onReadable = cb; },
							send(data: Uint8Array) {
								if (!cableConnected) {
									netLastError = 'Network cable disconnected';
									emitNetStats();
									throw new Error('Network cable disconnected');
								}
								txPackets += 1;
								txBytes += data.byteLength;
								callbacks.onNetActivity?.('tx');
								emitNetStats();
								inner.send(data);
							},
							read(max: number, peek?: boolean) {
								const chunk = inner.read(max, peek);
								if (chunk && chunk.byteLength > 0 && !peek) {
									rxPackets += 1;
									rxBytes += chunk.byteLength;
									callbacks.onNetActivity?.('rx');
									emitNetStats();
								}
								return chunk;
							},
							waitReadable(timeoutMs?: number) { return inner.waitReadable(timeoutMs); },
							waitEstablished(timeoutMs?: number) { return inner.waitEstablished(timeoutMs); },
							waitWritable(timeoutMs?: number) { return inner.waitWritable(timeoutMs); },
							close() {
								activeStreams.delete(wrapped);
								inner.close();
							},
						};
						activeStreams.add(wrapped);
						return wrapped;
					},
				}
			: {}),
	};

	const emitSize = (w: number, h: number): void => {
		const rw = Math.max(1, Math.round(w));
		const rh = Math.max(1, Math.round(h));
		if (rw === lastW && rh === lastH) return;
		lastW = rw;
		lastH = rh;
		logicalW = rw;
		logicalH = rh;
		applyStageScale();
		callbacks.onSize?.(rw, rh);
	};

	const readKernelInstructions = (k: X86HleKernel | null): number => {
		if (!k) return 0;
		const raw = k as unknown as {
			instructionCount?: number;
			instructions?: number;
			totalInstructions?: number;
			x64Cpu?: { instructionCount?: number };
			cpu?: { instructionCount?: number; instructions?: number };
		};
		if (typeof raw.x64Cpu?.instructionCount === 'number' && Number.isFinite(raw.x64Cpu.instructionCount)) {
			return raw.x64Cpu.instructionCount;
		}
		if (typeof raw.cpu?.instructionCount === 'number' && Number.isFinite(raw.cpu.instructionCount)) {
			return raw.cpu.instructionCount;
		}
		if (typeof raw.instructionCount === 'number' && Number.isFinite(raw.instructionCount)) {
			return raw.instructionCount;
		}
		if (typeof raw.totalInstructions === 'number' && Number.isFinite(raw.totalInstructions)) {
			return raw.totalInstructions;
		}
		if (typeof raw.instructions === 'number' && Number.isFinite(raw.instructions)) {
			return raw.instructions;
		}
		return typeof raw.cpu?.instructions === 'number' && Number.isFinite(raw.cpu.instructions)
			? raw.cpu.instructions
			: 0;
	};

	const getPerfStats = (): WinCe100PerfStats => {
		const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
		const dtMs = now - lastPerfSampleAt;
		if (dtMs >= 200) {
			const df = Math.max(0, paintedFrames - lastPerfSampleFrames);
			lastHostFps = (df * 1000) / dtMs;
			lastPerfSampleAt = now;
			lastPerfSampleFrames = paintedFrames;
		}
		const fsInsns = readKernelInstructions(filesysKernel);
		const shInsns = readKernelInstructions(shellKernel);
		let childInsns = 0;
		const processes: WinCe100PerfStats['processes'] = [];
		if (filesysKernel) {
			processes.push({
				pid: 1201,
				imageName: 'filesys.exe',
				windowTitle: 'Object Store',
				workingSetBytes: 24 * 1024 * 1024,
				cpuMs: Math.round(fsInsns / 20_000),
				state: 'RUN',
			});
		}
		if (shellKernel) {
			processes.push({
				pid: 1202,
				imageName: 'shell32.exe',
				windowTitle: 'Windows CE 1.0 Shell',
				workingSetBytes: 24 * 1024 * 1024,
				cpuMs: Math.round(shInsns / 20_000),
				state: 'RUN',
			});
		}
		for (let i = 0; i < childRuns.length; i++) {
			const ci = readKernelInstructions(childRuns[i].kernel);
			childInsns += ci;
			processes.push({
				pid: 1203 + i,
				imageName: 'ce-app.exe',
				windowTitle: 'Windows CE App',
				workingSetBytes: 16 * 1024 * 1024,
				cpuMs: Math.round(ci / 20_000),
				state: 'RUN',
			});
		}
		return {
			paintedFrames,
			hostFps: lastHostFps,
			instructions: fsInsns + shInsns + childInsns,
			memoryMb: 48 + childRuns.length * 16,
			processes,
		};
	};

	const abortController = new AbortController();
	const fetchGzippedAsset = async (url: string): Promise<Uint8Array> => {
		const res = await fetch(url, { signal: abortController.signal });
		if (!res.ok) {
			throw new Error(`HTTP ${res.status} ${res.statusText || ''} fetching ${url}`.trim());
		}
		if (url.endsWith('.gz')) {
			if (!res.body) {
				throw new Error(`Empty response body while decompressing ${url}`);
			}
			const buf = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
			return new Uint8Array(buf);
		}
		return new Uint8Array(await res.arrayBuffer());
	};

	const stop = (): void => {
		if (disposed) return;
		disposed = true;
		resizeObserver?.disconnect();
		abortController.abort();
		for (const stream of activeStreams) {
			try {
				stream.close();
			} catch {
				// Ignore close errors during teardown.
			}
		}
		activeStreams.clear();
		for (const child of childRuns) {
			try {
				child.loop?.stop();
			} catch {
				// Ignore teardown errors on child CE 1.0 processes.
			}
			try {
				child.kernel.dispose();
			} catch {
				// Ignore dispose errors on child CE 1.0 processes.
			}
		}
		childRuns.length = 0;
		if (shellLoop) {
			shellLoop.stop();
			shellLoop = null;
		}
		if (filesysLoop) {
			filesysLoop.stop();
			filesysLoop = null;
		}
		if (detachRenderer) {
			detachRenderer();
			detachRenderer = null;
		}
		if (shellKernel) {
			shellKernel.dispose();
			shellKernel = null;
		}
		if (filesysKernel) {
			filesysKernel.dispose();
			filesysKernel = null;
		}
		if (renderer) {
			renderer.destroy();
			renderer = null;
		}
		outer.remove();
	};

	const focus = (): void => {
		renderer?.focusPrimaryWindow();
	};

	void (async () => {
		try {
			callbacks.onStatus?.('Loading Windows CE 1.0 assets...');
			emitSize(480, 240);
			const [vibeKernel, shellBytes, filesysBytes, coredllBytes, obstrBytes] = await Promise.all([
				getKernel(),
				fetchGzippedAsset('/wince/ce100/shell32.exe.gz'),
				fetchGzippedAsset('/wince/ce100/filesys.exe.gz'),
				fetchGzippedAsset('/wince/ce100/coredll.dll.gz'),
				fetchGzippedAsset('/wince/ce100/wceobstr.dat.gz'),
			]);
			if (disposed || !renderer) return;

			const ntKernel = await initNtKernelForProfile(vibeKernel.fs, 'win95');
			if (disposed || !renderer) return;

			const files: Record<string, Uint8Array> = {
				'shell32.exe': shellBytes,
				'filesys.exe': filesysBytes,
				'coredll.dll': coredllBytes,
				'wceobstr.dat': obstrBytes,
			};
			const cwd = 'C:\\Windows';
			const env = { PegEmulDir: cwd };
			const bootConfig = getInteractiveBootConfig(shellBytes.byteLength);

			callbacks.onStatus?.('Starting filesys.exe...');
			// CE 1.0 binaries are not indexed in public/catalogs/aot-index.json.br; skip the
			// 250 ms awaitInitialAot stall on filesys.exe, shell32.exe, and child launches.
			const ce100AotWaitMs = 0;

			const fsKernel = await createMainThreadHleKernel({
				kernel: ntKernel,
				commandLine: quoteWinArg(`${cwd}\\filesys.exe`),
				compatProfile: 'win95',
				screenWidth: 480,
				screenHeight: 240,
				jitTiering: bootConfig.jitTiering,
				enableAot: false,
				aotWaitMs: ce100AotWaitMs,
				systemProvider: win32SystemProvider,
				memoryMb: 24,
				maxMemoryMb: 64,
				pid: 1201,
				env,
				netTransport,
				callbacks: {
					onStderr: (text) => {
						if (!disposed && text.trim()) {
							console.warn('[wince100 filesys]', text.trim());
						}
					},
				},
			});
			if (disposed || !renderer) {
				fsKernel.dispose();
				return;
			}
			filesysKernel = fsKernel;
			// Resident CE 1.0 system server: do not kill its main-thread INFINITE wait after 15 s.
			(fsKernel.win32 as any).mainInfiniteWaitTimeoutMs = 0x7fff_ffff;
			if ((fsKernel.win32 as any).gdi) (fsKernel.win32 as any).gdi.crispAliasedText = true;
			await fsKernel.loadBundle({
				exeName: 'filesys.exe',
				files,
				cwd,
			});
			if (disposed || !renderer) return;

			// Give filesys.exe bounded warm-up rounds to initialize wceobstr.dat and FILESYS_API_*
			// IPC objects before shell32.exe executes coredll.dll DllMain.
			for (let i = 0; i < 10; i++) {
				await fsKernel.runFrame(100_000, 50);
				if (disposed || !renderer) return;
				const started = (fsKernel.win32 as any)?.sharedIpc?.events?.get('filesys_started_event');
				if (started?.signaled) break;
			}

			callbacks.onStatus?.('Starting shell32.exe...');
			const treeSink = createCoalescedTreeSink((tree) => {
				if (disposed || !renderer) return;
				renderer.renderWindowTree(tree);
				const primary = tree.windows.find((w) => w.visible && w.parentHwnd === 0);
				if (primary) {
					const pw = primary.rect.right - primary.rect.left;
					const ph = primary.rect.bottom - primary.rect.top;
					if (pw > 0 && ph > 0) {
						emitSize(pw, ph);
						callbacks.onStatus?.('Running');
					}
				}
			});

			const shKernel = await createMainThreadHleKernel({
				kernel: ntKernel,
				commandLine: quoteWinArg(`${cwd}\\shell32.exe`),
				compatProfile: 'win95',
				screenWidth: 480,
				screenHeight: 240,
				jitTiering: bootConfig.jitTiering,
				enableAot: false,
				aotWaitMs: ce100AotWaitMs,
				systemProvider: win32SystemProvider,
				memoryMb: 24,
				maxMemoryMb: 64,
				pid: 1202,
				env,
				netTransport,
				callbacks: {
					onStderr: (text) => {
						if (!disposed && text.trim()) {
							console.warn('[wince100 shell32]', text.trim());
						}
					},
					onWindowTreeUpdate: (tree) => {
						if (disposed || !renderer) return;
						paintedFrames += 1;
						treeSink.push(tree);
					},
					onFramebufferUpdate: (hwnd, width, height, rgba) => {
						if (disposed || !renderer) return;
						paintedFrames += 1;
						renderer.updateFramebuffer(hwnd, width, height, rgba);
					},
					onAudioPcm: (packet) => {
						if (disposed || !renderer) return;
						renderer.playAudioPcm(packet.sampleRate, packet.channels, packet.format, packet.pcm);
					},
					onShellExecute: (req) => {
						if (disposed) return false;
						const rawFile = req.file.trim().replace(/^"(.*)"$/, '$1').trim();
						if (!rawFile || !/\.exe$/i.test(rawFile)) return false;
						const baseName = rawFile.slice(Math.max(rawFile.lastIndexOf('\\'), rawFile.lastIndexOf('/')) + 1);
						if (!baseName || baseName.toLowerCase() === 'device.exe') return false;
						if (childRuns.length >= 4) {
							callbacks.onError?.(`Cannot launch ${baseName}: child process limit (4) reached`);
							return false;
						}
						void (async () => {
							const candidates = [rawFile];
							if (/\\windows\\windows\\/i.test(rawFile)) {
								candidates.push(rawFile.replace(/\\windows\\windows\\/i, '\\Windows\\'));
							}
							const cwdPosix = ntKernel.objectManager.windowsToPosix(cwd);
							let exeBytes: Uint8Array | null = null;
							let resolvedWinPath = rawFile;
							for (const cand of candidates) {
								try {
									const posix = ntKernel.objectManager.windowsToPosix(cand, cwdPosix);
									const data = await ntKernel.fs.readFileBytes(posix);
									if (data.byteLength >= 64 && data[0] === 0x4d && data[1] === 0x5a) {
										exeBytes = data;
										resolvedWinPath = cand;
										break;
									}
								} catch {
									// Try next normalized candidate path.
								}
							}
							if (!exeBytes || disposed) {
								if (!disposed) {
									callbacks.onError?.(`Missing executable in Windows CE 1.0 object store: ${rawFile}`);
								}
								return;
							}
							const childPid = nextChildPid++;
							const childFiles: Record<string, Uint8Array> = { ...files, [baseName]: exeBytes };
							const childCmd = req.parameters ? `${quoteWinArg(resolvedWinPath)} ${req.parameters}` : quoteWinArg(resolvedWinPath);
							// Keep shell32.exe's hwnd namespace isolated until Win32HtmlRenderer scopes hwnds per PID.
							const childKernel = await createMainThreadHleKernel({
								kernel: ntKernel,
								commandLine: childCmd,
								compatProfile: 'win95',
								screenWidth: 480,
								screenHeight: 240,
								jitTiering: bootConfig.jitTiering,
								enableAot: false,
								aotWaitMs: ce100AotWaitMs,
								systemProvider: win32SystemProvider,
								memoryMb: 16,
								maxMemoryMb: 32,
								pid: childPid,
								env,
								netTransport,
								callbacks: {
									onStderr: (text) => {
										if (disposed || !text.trim()) return;
										console.warn(`[wince100 ${baseName}]`, text.trim());
										if (/win32-fallback|wild-jump/i.test(text)) {
											callbacks.onError?.(`${baseName}: ${text.trim()}`);
										}
									},
									onExit: (exitCode, reason) => {
										const idx = childRuns.findIndex((c) => c.kernel === childKernel);
										if (idx >= 0) childRuns.splice(idx, 1);
										childKernel.dispose();
										if (!disposed && exitCode !== 0) {
											callbacks.onError?.(`${baseName} exited with code ${exitCode} (${reason})`);
										}
									},
								},
							});
							if (disposed) {
								childKernel.dispose();
								return;
							}
							(childKernel.win32 as any).mainInfiniteWaitTimeoutMs = 0x7fff_ffff;
							if ((childKernel.win32 as any).gdi) (childKernel.win32 as any).gdi.crispAliasedText = true;
							const entry: { loop: X86HleStepLoopHandle | null; kernel: X86HleKernel } = {
								loop: null,
								kernel: childKernel,
							};
							childRuns.push(entry);
							try {
								await childKernel.loadBundle({ exeName: baseName, files: childFiles, cwd });
								if (disposed) return;
								entry.loop = childKernel.stepLoop({
									maxInstructionsPerFrame: bootConfig.maxInstructionsPerFrame,
									maxWallMs: bootConfig.maxWallMs,
									bootMaxInstructionsPerFrame: bootConfig.bootMaxInstructionsPerFrame,
									bootMaxWallMs: bootConfig.bootMaxWallMs,
									frameIntervalMs: bootConfig.frameIntervalMs,
									onExit: () => {
										const idx = childRuns.findIndex((c) => c.kernel === childKernel);
										if (idx >= 0) childRuns.splice(idx, 1);
										childKernel.dispose();
									},
									onError: (err: unknown) => {
										if (disposed || isAbortError(err)) return;
										callbacks.onError?.(`${baseName} error: ${formatError(err).summary}`);
									},
								});
							} catch (err) {
								const idx = childRuns.findIndex((c) => c.kernel === childKernel);
								if (idx >= 0) childRuns.splice(idx, 1);
								childKernel.dispose();
								if (!disposed && !isAbortError(err)) {
									callbacks.onError?.(`Failed to start ${baseName}: ${formatError(err).summary}`);
								}
							}
						})();
						return true;
					},
					onExit: (exitCode, reason) => {
						if (disposed) return;
						if (exitCode !== 0) {
							console.warn(`[wince100] shell32.exe exited with code ${exitCode} (${reason})`);
							callbacks.onError?.(`shell32.exe exited with code ${exitCode} (${reason})`);
						} else {
							console.warn(`[wince100] shell32.exe exited cleanly (${reason})`);
							callbacks.onStatus?.('Stopped');
						}
					},
				},
			});
			if (disposed || !renderer) {
				shKernel.dispose();
				return;
			}
			shellKernel = shKernel;
			// Resident CE 1.0 shell main thread parks on an unnamed event while UI worker threads run.
			(shKernel.win32 as any).mainInfiniteWaitTimeoutMs = 0x7fff_ffff;
			if ((shKernel.win32 as any).gdi) (shKernel.win32 as any).gdi.crispAliasedText = true;
			// Start filesys.exe before shell32.exe runs coredll.dll DllMain so
			// FILESYS_API_READY_EVENT RPCs do not hit two 15s timeouts during loadBundle.
			filesysLoop = fsKernel.stepLoop({
				maxInstructionsPerFrame: bootConfig.maxInstructionsPerFrame,
				maxWallMs: bootConfig.maxWallMs,
				bootMaxInstructionsPerFrame: bootConfig.bootMaxInstructionsPerFrame,
				bootMaxWallMs: bootConfig.bootMaxWallMs,
				frameIntervalMs: bootConfig.frameIntervalMs,
				onExit: (result: X86HleRunResult) => {
					if (disposed) return;
					if (result.exitCode !== 0) {
						callbacks.onError?.(
							`filesys.exe exited with code ${result.exitCode} after ${result.instructions} instructions`,
						);
					}
				},
				onError: (err: unknown) => {
					if (disposed || isAbortError(err)) return;
					callbacks.onError?.(`filesys.exe error: ${formatError(err).summary}`);
				},
			});

			try {
				await shKernel.loadBundle({
					exeName: 'shell32.exe',
					files,
					cwd,
				});
			} catch (err) {
				try {
					filesysLoop?.stop();
				} catch {
					// Ignore teardown errors during failed loadBundle.
				}
				filesysLoop = null;
				throw err;
			}
			if (disposed || !renderer) return;

			detachRenderer = renderer.attachToKernel(shKernel);
			const initialTree = shKernel.getWindowTreeSnapshot();
			renderer.renderWindowTree(initialTree);
			paintedFrames += 1;
			renderer.focusPrimaryWindow();
			callbacks.onStatus?.('Running');

			shellLoop = shKernel.stepLoop({
				maxInstructionsPerFrame: bootConfig.maxInstructionsPerFrame,
				maxWallMs: bootConfig.maxWallMs,
				bootMaxInstructionsPerFrame: bootConfig.bootMaxInstructionsPerFrame,
				bootMaxWallMs: bootConfig.bootMaxWallMs,
				frameIntervalMs: bootConfig.frameIntervalMs,
				onExit: (result: X86HleRunResult) => {
					if (disposed) return;
					if (result.exitCode !== 0) {
						callbacks.onError?.(
							`shell32.exe exited with code ${result.exitCode} after ${result.instructions} instructions`,
						);
					} else {
						callbacks.onStatus?.('Stopped');
					}
				},
				onError: (err: unknown) => {
					if (disposed || isAbortError(err)) return;
					callbacks.onError?.(`shell32.exe error: ${formatError(err).summary}`);
				},
			});
		} catch (err) {
			if (disposed || isAbortError(err)) return;
			const msg = formatError(err).summary;
			callbacks.onError?.(msg);
		}
	})();

	return { stop, focus, setCableConnected, getNetStats, getPerfStats };
}
