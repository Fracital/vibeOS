// Dedicated ES module Web Worker for https://roblox.in.net/studiowin.
// Runs NtKernel, X86HleKernel, parallel HLE2 snapshot decode, AOT PE32-to-WASM
// binding, StartPageResumeController, and OffscreenCanvas WebGL2/EGL off the
// browser main UI thread. Zero sharedMemory: true (AOT WASM uses unshared memory).

import { brotliDecode } from '../../src/dos/brotliDecode';
import {
	createChunkedBundleResolver,
	type ChunkedBundleManifest,
} from '../../src/dom/chunkedAppBundle';
import { NtKernel } from '../../src/nt/ntoskrnl';
import type { NtFsLike, NtFsStat } from '../../src/nt/types';
import { bindStudioAotModules } from '../../src/nt/x86hle/aotWasmLoader';
import type { DirectListingFs, DirectVfsEntry } from '../../src/nt/x86hle/directVfs';
import {
	decodeHleSnapshot,
	decodeHleSnapshotFromChunks,
	encodeHleSnapshot,
	restoreX86HleSnapshot,
	saveX86HleSnapshot,
	type HleSnapshot,
	type HleSnapshotManifest,
} from '../../src/nt/x86hle/hleSnapshot';
import { ensureOsWasmModulesInitialized } from '../../src/nt/x86hle/osWasmInit';
import {
	deliverRobloxStudioAuthCallback,
	onRobloxTestModeLaunch,
	type RobloxAuthDeliveryResult,
} from '../../src/nt/x86hle/robloxAuthPipe';
import {
	enableStudioDefaultDockLayoutFlags,
	enableStudioLocalCoreScriptsFlag,
} from '../../src/nt/x86hle/robloxDockLayout';
import { inspectManifestStudioPlugins } from '../../src/nt/x86hle/robloxStudioPlugins';
import {
	X86HleKernel,
	type X86HleRunOptions,
	type X86HleRunResult,
} from '../../src/nt/x86hle/runner';
import {
	probeAuthenticatedStudioUser,
	resolveStudioSnapshotPlan,
	type StudioAuthenticatedUser,
	type StudioAuthMode,
} from '../../src/nt/x86hle/studioSnapshotSelect';
import {
	createStudioStartPageResumeController,
	findStudioLoginModalWindow,
	type StartPageResumeState,
	type StudioStartPageResumeController,
} from '../../src/nt/x86hle/studioStartPageResume';
import { initSurfaceWasmFromUrl } from '../../src/nt/x86hle/surfaceWasm';
import {
	loadVibeHleWasm,
	VIBE_HLE_WASM_URL,
	WasmHleEngine,
} from '../../src/nt/x86hle/wasmHleEngine';
import {
	enableStudioOpenGLViewportFlags,
	enableStudioRespectHostQsgRenderLoopFlags,
	isHostWebGL2Available,
} from '../../src/nt/x86hle/webgl2Bridge';
import type {
	VirtualHostMapping,
	WebView2Color,
	WebView2HostAdapter,
	WebView2HostCallbacks,
	WebView2Rect,
} from '../../src/nt/x86hle/webview2';
import { createFetchWinNetTransport } from '../../src/nt/x86hle/winNet';

const STUDIO_BUNDLE_BASE_URL = '/roblox-studio';
const STUDIO_BUNDLE_URL_PREFIX = '/roblox-studio/';
const CACHE_NAME = 'vibestudio-snapshot-v2';

interface WorkerScopeLike {
	postMessage(message: unknown, transfer?: Transferable[]): void;
	addEventListener(type: string, listener: (ev: MessageEvent<unknown>) => void): void;
}

const workerScope = self as unknown as WorkerScopeLike;

function postMsg(message: unknown, transfer?: Transferable[]): void {
	if (transfer && transfer.length > 0) {
		workerScope.postMessage(message, transfer);
	} else {
		workerScope.postMessage(message);
	}
}

function normalizePosix(p: string): string {
	const cleaned = p.replace(/\\/g, '/').replace(/\/+/g, '/');
	const parts = cleaned.split('/').filter((s) => s.length > 0 && s !== '.');
	const out: string[] = [];
	for (const part of parts) {
		if (part === '..') out.pop();
		else out.push(part);
	}
	return '/' + out.join('/');
}

function normalizeKey(p: string): string {
	return normalizePosix(p).toLowerCase();
}

interface BundleBackedMemNtFs extends NtFsLike, DirectListingFs {
	mountBundleManifest(
		manifest: ChunkedBundleManifest,
		rootPosix: string,
		appDataGlobalSettingsPosix?: string,
		excludePrefixes?: readonly string[],
	): number;
	mountDeferredPrefixes(
		manifest: ChunkedBundleManifest,
		rootPosix: string,
		includePrefixes: readonly string[],
	): number;
}

function createMemNtFs(
	bundleResolver: ReturnType<typeof createChunkedBundleResolver>,
	onBundleFileFetched?: () => void,
): BundleBackedMemNtFs {
	const dirs = new Set<string>(['/']);
	const files = new Map<string, { data: Uint8Array; mtime: number; displayName: string }>();
	const deleted = new Set<string>();
	const bundleFiles = new Map<string, { bundleUrl: string; size: number }>();
	const bundleDirChildren = new Map<string, Map<string, string>>();
	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	const ensureParentDirs = (pathKey: string): void => {
		const parts = pathKey.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
			deleted.delete(cur);
		}
	};

	const registerBundlePath = (posixPath: string, bundleUrl: string, size: number): void => {
		const normOrig = normalizePosix(posixPath);
		const key = normOrig.toLowerCase();
		bundleFiles.set(key, { bundleUrl, size });
		const origParts = normOrig.split('/').filter(Boolean);
		let curKey = '';
		for (let i = 0; i < origParts.length; i++) {
			const parentKey = curKey || '/';
			const partOrig = origParts[i]!;
			const partLower = partOrig.toLowerCase();
			let children = bundleDirChildren.get(parentKey);
			if (!children) {
				children = new Map<string, string>();
				bundleDirChildren.set(parentKey, children);
			}
			if (!children.has(partLower)) {
				children.set(partLower, partOrig);
			}
			curKey += '/' + partLower;
			if (i < origParts.length - 1 && !bundleDirChildren.has(curKey)) {
				bundleDirChildren.set(curKey, new Map<string, string>());
			}
		}
	};

	return {
		mountBundleManifest(manifest, rootPosix, appDataGlobalSettingsPosix, excludePrefixes) {
			const root = normalizePosix(rootPosix).replace(/\/+$/, '');
			const normalizedExcludes = (excludePrefixes ?? [])
				.map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase())
				.filter(Boolean);
			let count = 0;
			let globalSettingsEntry: { bundleUrl: string; size: number } | null = null;
			for (const entry of manifest.files) {
				if (!entry || typeof entry.path !== 'string') continue;
				const rel = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
				if (!rel) continue;
				const relLower = rel.toLowerCase();
				if (normalizedExcludes.some((prefix) => relLower.startsWith(prefix))) continue;
				const bundleUrl = `${STUDIO_BUNDLE_URL_PREFIX}${rel}`;
				registerBundlePath(`${root}/${rel}`, bundleUrl, entry.size);
				count += 1;
				if (relLower === 'globalsettings_13.xml') {
					globalSettingsEntry = { bundleUrl, size: entry.size };
				}
			}
			if (globalSettingsEntry && appDataGlobalSettingsPosix) {
				registerBundlePath(
					appDataGlobalSettingsPosix,
					globalSettingsEntry.bundleUrl,
					globalSettingsEntry.size,
				);
			}
			return count;
		},
		mountDeferredPrefixes(manifest, rootPosix, includePrefixes) {
			const root = normalizePosix(rootPosix).replace(/\/+$/, '');
			const normalizedIncludes = includePrefixes
				.map((p) => p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase())
				.filter(Boolean);
			if (normalizedIncludes.length === 0) return 0;
			let count = 0;
			for (const entry of manifest.files) {
				if (!entry || typeof entry.path !== 'string') continue;
				const rel = entry.path.replace(/\\/g, '/').replace(/^\/+/, '');
				if (!rel) continue;
				const relLower = rel.toLowerCase();
				if (!normalizedIncludes.some((prefix) => relLower.startsWith(prefix))) continue;
				const bundleUrl = `${STUDIO_BUNDLE_URL_PREFIX}${rel}`;
				registerBundlePath(`${root}/${rel}`, bundleUrl, entry.size);
				count += 1;
			}
			return count;
		},
		async readFile(path: string): Promise<string> {
			return decoder.decode(await this.readFileBytes(path));
		},
		async writeFile(path: string, data: string): Promise<void> {
			const orig = normalizePosix(path);
			const key = orig.toLowerCase();
			ensureParentDirs(key);
			deleted.delete(key);
			const displayName = orig.slice(orig.lastIndexOf('/') + 1);
			files.set(key, { data: encoder.encode(data), mtime: Date.now(), displayName });
		},
		async readFileBytes(path: string): Promise<Uint8Array> {
			const key = normalizeKey(path);
			const f = files.get(key);
			if (f) return f.data.slice();
			if (!deleted.has(key)) {
				const bundled = bundleFiles.get(key);
				if (bundled) {
					const bytes = await bundleResolver.resolveUrl(bundled.bundleUrl);
					if (bytes) {
						onBundleFileFetched?.();
						return bytes.slice();
					}
				}
			}
			throw new Error(`ENOENT: ${normalizePosix(path)}`);
		},
		async writeFileBytes(path: string, data: Uint8Array): Promise<void> {
			const orig = normalizePosix(path);
			const key = orig.toLowerCase();
			ensureParentDirs(key);
			deleted.delete(key);
			const displayName = orig.slice(orig.lastIndexOf('/') + 1);
			files.set(key, { data: data.slice(), mtime: Date.now(), displayName });
		},
		async readdir(path: string): Promise<string[]> {
			const key = normalizeKey(path);
			const prefix = key === '/' ? '/' : key + '/';
			const names = new Map<string, string>();
			const bundledChildren = bundleDirChildren.get(key);
			if (bundledChildren) {
				for (const [lower, orig] of bundledChildren.entries()) {
					if (!deleted.has(prefix + lower)) names.set(lower, orig);
				}
			}
			for (const d of dirs) {
				if (d !== key && d.startsWith(prefix)) {
					const rest = d.slice(prefix.length);
					const slash = rest.indexOf('/');
					const child = slash === -1 ? rest : rest.slice(0, slash);
					if (child && !names.has(child)) names.set(child, child);
				}
			}
			for (const [k, v] of files.entries()) {
				if (k.startsWith(prefix)) {
					const rest = k.slice(prefix.length);
					const slash = rest.indexOf('/');
					const child = slash === -1 ? rest : rest.slice(0, slash);
					if (child && !names.has(child)) {
						names.set(child, slash === -1 ? v.displayName : child);
					}
				}
			}
			return Array.from(names.values());
		},
		async listDirWithStats(posixDir: string): Promise<DirectVfsEntry[]> {
			const key = normalizeKey(posixDir);
			const prefix = key === '/' ? '/' : key + '/';
			const entries = new Map<string, DirectVfsEntry>();
			const bundledChildren = bundleDirChildren.get(key);
			if (bundledChildren) {
				for (const [lower, orig] of bundledChildren.entries()) {
					const childKey = prefix + lower;
					if (deleted.has(childKey)) continue;
					const bf = bundleFiles.get(childKey);
					if (bf) {
						entries.set(lower, { name: orig, isDirectory: false, size: bf.size, mtimeMs: 0 });
					} else if (bundleDirChildren.has(childKey)) {
						entries.set(lower, { name: orig, isDirectory: true, size: 0, mtimeMs: 0 });
					}
				}
			}
			for (const d of dirs) {
				if (d !== key && d.startsWith(prefix)) {
					const rest = d.slice(prefix.length);
					const slash = rest.indexOf('/');
					const child = slash === -1 ? rest : rest.slice(0, slash);
					if (child && !entries.has(child)) {
						entries.set(child, { name: child, isDirectory: true, size: 0, mtimeMs: 0 });
					}
				}
			}
			for (const [k, v] of files.entries()) {
				if (k.startsWith(prefix)) {
					const rest = k.slice(prefix.length);
					const slash = rest.indexOf('/');
					const child = slash === -1 ? rest : rest.slice(0, slash);
					if (child) {
						if (slash === -1) {
							entries.set(child, {
								name: v.displayName,
								isDirectory: false,
								size: v.data.byteLength,
								mtimeMs: v.mtime,
							});
						} else if (!entries.has(child)) {
							entries.set(child, { name: child, isDirectory: true, size: 0, mtimeMs: 0 });
						}
					}
				}
			}
			return Array.from(entries.values());
		},
		async mkdir(path: string, options?: { recursive?: boolean }): Promise<void> {
			const key = normalizeKey(path);
			deleted.delete(key);
			if (options?.recursive) {
				const parts = key.split('/').filter(Boolean);
				let cur = '';
				for (const part of parts) {
					cur += '/' + part;
					dirs.add(cur);
					deleted.delete(cur);
				}
			} else {
				dirs.add(key);
			}
		},
		async rm(path: string, options?: { recursive?: boolean }): Promise<void> {
			const key = normalizeKey(path);
			files.delete(key);
			if (bundleFiles.has(key) || bundleDirChildren.has(key)) deleted.add(key);
			if (options?.recursive) {
				const prefix = key === '/' ? '/' : key + '/';
				for (const k of Array.from(files.keys())) {
					if (k.startsWith(prefix)) files.delete(k);
				}
				for (const d of Array.from(dirs)) {
					if (d === key || d.startsWith(prefix)) dirs.delete(d);
				}
				for (const k of bundleFiles.keys()) {
					if (k === key || k.startsWith(prefix)) deleted.add(k);
				}
			} else {
				dirs.delete(key);
			}
		},
		async exists(path: string): Promise<boolean> {
			const key = normalizeKey(path);
			if (dirs.has(key) || files.has(key)) return true;
			if (deleted.has(key)) return false;
			return bundleFiles.has(key) || bundleDirChildren.has(key);
		},
		async stat(path: string): Promise<NtFsStat> {
			const key = normalizeKey(path);
			const f = files.get(key);
			if (f) return { size: f.data.byteLength, mtimeMs: f.mtime, isDirectory: false, isFile: true };
			if (dirs.has(key)) return { size: 0, mtimeMs: Date.now(), isDirectory: true, isFile: false };
			if (!deleted.has(key)) {
				const bundled = bundleFiles.get(key);
				if (bundled) return { size: bundled.size, mtimeMs: 0, isDirectory: false, isFile: true };
				if (bundleDirChildren.has(key)) return { size: 0, mtimeMs: 0, isDirectory: true, isFile: false };
			}
			throw new Error(`ENOENT: ${normalizePosix(path)}`);
		},
		async rename(oldPath: string, newPath: string): Promise<void> {
			const srcKey = normalizeKey(oldPath);
			const dstOrig = normalizePosix(newPath);
			const dstKey = dstOrig.toLowerCase();
			let data: Uint8Array | null = null;
			let mtime = Date.now();
			const f = files.get(srcKey);
			if (f) {
				data = f.data;
				mtime = f.mtime;
			} else if (!deleted.has(srcKey)) {
				const bundled = bundleFiles.get(srcKey);
				if (bundled) {
					const bytes = await bundleResolver.resolveUrl(bundled.bundleUrl);
					if (bytes) {
						onBundleFileFetched?.();
						data = bytes.slice();
					}
				}
			}
			if (!data) throw new Error(`ENOENT: ${normalizePosix(oldPath)}`);
			ensureParentDirs(dstKey);
			deleted.delete(dstKey);
			const displayName = dstOrig.slice(dstOrig.lastIndexOf('/') + 1);
			files.set(dstKey, { data, mtime, displayName });
			files.delete(srcKey);
			if (bundleFiles.has(srcKey)) deleted.add(srcKey);
		},
	};
}

function formatMb(bytes: number): string {
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface WorkerDiag {
	snapshotUrl: string;
	snapshotStage: string;
	authMode: StudioAuthMode;
	authenticatedUser: StudioAuthenticatedUser | null;
	autoLoginTriggered: boolean;
	directPlaceState: 'idle' | 'loading-prebaked' | 'opening-from-startpage' | 'ready';
	initialActionApplied: boolean;
	initialActionTarget: string | null;
	aotModulesLoaded: number;
	aotBlocksCount: number;
	aotInsns: number;
	aotHitPct: number;
	stage: string;
	error: string | null;
	chunksDone: number;
	chunksTotal: number;
	loadedBytes: number;
	totalBytes: number;
	rawBytes: number;
	cacheHits: number;
	decodeMs: number;
	fetchGunzipMs: number;
	manifestMs: number;
	osWasmLoaded: number;
	osWasmTotal: number;
	engine: 'wasm' | 'ts';
	wasmHleLoaded: boolean;
	wasmSurfaceLoaded: boolean;
	resumeMs: number;
	windowCount: number;
	visibleWindowCount: number;
	framebufferUpdates: number;
	lastFramebuffer: { hwnd: number; width: number; height: number } | null;
	instructions: number;
	exited: boolean;
	exitCode: number | null;
	windowTitles: string[];
	webgl2Stats: ReturnType<X86HleKernel['win32']['graphics']['getWebGL2Stats']>;
	eglStats: ReturnType<X86HleKernel['win32']['libernt']['win3d']['getEglStats']> | null;
	wglSwapBuffersCount?: number;
	glDrawCount?: number;
	glClearCount?: number;
	missingWglProcs?: string[];
	guestLogCount: number;
	guestLogs: string[];
	runtimeSnapshot: ReturnType<typeof buildRuntimeDiagSnapshot> | null;
	lastShellExecute: { verb: string; file: string; parameters: string } | null;
	lastOAuthDelivery: (RobloxAuthDeliveryResult & { status?: number; callbackPrefix?: string }) | null;
	bundleFilesIndexed: number;
	bundleFilesFetched: number;
	builtInPluginsIndexed: number;
	standalonePluginsIndexed: number;
	hasRibbonXml: boolean;
	startPageResume: StartPageResumeState | null;
}

const diag: WorkerDiag = {
	snapshotUrl: '',
	snapshotStage: '',
	authMode: 'guest-prebaked-auth',
	authenticatedUser: null,
	autoLoginTriggered: false,
	directPlaceState: 'idle',
	initialActionApplied: false,
	initialActionTarget: null,
	aotModulesLoaded: 0,
	aotBlocksCount: 0,
	aotInsns: 0,
	aotHitPct: 0,
	stage: 'init',
	error: null,
	chunksDone: 0,
	chunksTotal: 0,
	loadedBytes: 0,
	totalBytes: 0,
	rawBytes: 0,
	cacheHits: 0,
	decodeMs: 0,
	fetchGunzipMs: 0,
	manifestMs: 0,
	osWasmLoaded: 0,
	osWasmTotal: 0,
	engine: 'ts',
	wasmHleLoaded: false,
	wasmSurfaceLoaded: false,
	resumeMs: 0,
	windowCount: 0,
	visibleWindowCount: 0,
	framebufferUpdates: 0,
	lastFramebuffer: null,
	instructions: 0,
	exited: false,
	exitCode: null,
	windowTitles: [],
	webgl2Stats: null,
	eglStats: null,
	guestLogCount: 0,
	guestLogs: [],
	runtimeSnapshot: null,
	lastShellExecute: null,
	lastOAuthDelivery: null,
	bundleFilesIndexed: 0,
	bundleFilesFetched: 0,
	builtInPluginsIndexed: 0,
	standalonePluginsIndexed: 0,
	hasRibbonXml: false,
	startPageResume: null,
};

let hleKernelRef: X86HleKernel | null = null;
let wasmEngineRef: WasmHleEngine | null = null;
let startPageResumeRef: StudioStartPageResumeController | null = null;
let mountStudioPluginsFn: (() => number) | null = null;
let unregisterTestModeRef: (() => void) | null = null;
let hostOrigin = '';
let pendingHostRpcId = 1;
const pendingHostRpcs = new Map<
	number,
	{ resolve: (value: unknown) => void; reject: (err: Error) => void }
>();
const guestLogs: string[] = [];
const pluginLogs: string[] = [];
const GRAPHICS_LOG_RE = /FLog::Graphics|RenderJob|Ogre|Place|Open|Error|Validate|DeviceGL|SwapBuffers|ContextGL/i;

function recordGuestLog(line: string): void {
	guestLogs.push(line);
	if (guestLogs.length > 2000) guestLogs.shift();
	diag.guestLogCount += 1;
	if (GRAPHICS_LOG_RE.test(line)) {
		diag.guestLogs.push(line);
		if (diag.guestLogs.length > 150) diag.guestLogs.shift();
	}
}

function callHostRpc<T = unknown>(method: string, payload?: unknown): Promise<T> {
	const id = pendingHostRpcId++;
	return new Promise<T>((resolve, reject) => {
		pendingHostRpcs.set(id, {
			resolve: (v) => resolve(v as T),
			reject,
		});
		postMsg({ type: 'host-rpc', id, method, payload });
	});
}

function createWorkerWebView2HostBridge(): {
	adapter: WebView2HostAdapter;
	handleHostEvent: (args: unknown[]) => void;
	handleExecResult: (requestId: number, resultJson: string) => void;
	reset: () => void;
} {
	let callbacks: WebView2HostCallbacks = {};
	let nextExecId = 1;
	const pendingExec = new Map<number, (resultJson: string) => void>();

	const postWv2 = (payload: Record<string, unknown>): void => {
		postMsg({ type: 'webview2', ...payload });
	};

	const adapter: WebView2HostAdapter = {
		createSurface(controllerId: number, hwnd: number, bounds: WebView2Rect, visible: boolean): void {
			postWv2({ op: 'createSurface', controllerId, hwnd, bounds, visible });
		},
		updateBounds(controllerId: number, bounds: WebView2Rect, zoomFactor: number): void {
			postWv2({ op: 'updateBounds', controllerId, bounds, zoomFactor });
		},
		setVisible(controllerId: number, visible: boolean): void {
			postWv2({ op: 'setVisible', controllerId, visible });
		},
		setBackgroundColor(controllerId: number, color: WebView2Color): void {
			postWv2({ op: 'setBackgroundColor', controllerId, color });
		},
		navigate(controllerId: number, url: string, virtualHostMap: ReadonlyMap<string, VirtualHostMapping>): void {
			postWv2({
				op: 'navigate',
				controllerId,
				url,
				virtualHosts: [...virtualHostMap.entries()],
			});
		},
		navigateToString(controllerId: number, html: string): void {
			postWv2({ op: 'navigateToString', controllerId, html });
		},
		reload(controllerId: number): void {
			postWv2({ op: 'reload', controllerId });
		},
		stop(controllerId: number): void {
			postWv2({ op: 'stop', controllerId });
		},
		goBack(controllerId: number): void {
			postWv2({ op: 'goBack', controllerId });
		},
		goForward(controllerId: number): void {
			postWv2({ op: 'goForward', controllerId });
		},
		executeScript(controllerId: number, script: string): string {
			postWv2({ op: 'executeScript', controllerId, script });
			return 'null';
		},
		executeScriptAsync(controllerId: number, script: string): Promise<string> {
			const requestId = nextExecId++;
			return new Promise<string>((resolve) => {
				pendingExec.set(requestId, resolve);
				postWv2({ op: 'executeScript', controllerId, script, requestId });
			});
		},
		addDocumentCreatedScript(controllerId: number, scriptId: string, script: string): void {
			postWv2({ op: 'addDocumentCreatedScript', controllerId, scriptId, script });
		},
		removeDocumentCreatedScript(controllerId: number, scriptId: string): void {
			postWv2({ op: 'removeDocumentCreatedScript', controllerId, scriptId });
		},
		postWebMessage(controllerId: number, message: string, isJson: boolean): void {
			postWv2({ op: 'postWebMessage', controllerId, message, isJson });
		},
		setVirtualHostMapping(controllerId: number, hostName: string, folderPath: string, accessKind: number): void {
			postWv2({ op: 'setVirtualHostMapping', controllerId, hostName, folderPath, accessKind });
		},
		clearVirtualHostMapping(controllerId: number, hostName: string): void {
			postWv2({ op: 'clearVirtualHostMapping', controllerId, hostName });
		},
		setCallbacks(next: WebView2HostCallbacks): void {
			callbacks = next;
		},
		close(controllerId: number): void {
			postWv2({ op: 'close', controllerId });
		},
	};

	const handleHostEvent = (args: unknown[]): void => {
		const kind = String(args[0] ?? '');
		const controllerId = Number(args[1] ?? 0);
		if (kind === 'navigationStarting') {
			callbacks.onNavigationStarting?.(controllerId, String(args[2] ?? ''), Boolean(args[3]), Boolean(args[4]));
		} else if (kind === 'navigationCompleted') {
			callbacks.onNavigationCompleted?.(controllerId, Boolean(args[2]), Number(args[3] ?? 0), String(args[4] ?? ''));
		} else if (kind === 'sourceChanged') {
			callbacks.onSourceChanged?.(controllerId, String(args[2] ?? ''));
		} else if (kind === 'titleChanged') {
			callbacks.onTitleChanged?.(controllerId, String(args[2] ?? ''));
		} else if (kind === 'webMessage') {
			callbacks.onWebMessageReceived?.(controllerId, String(args[2] ?? ''), Boolean(args[3]));
		} else if (kind === 'externalUri') {
			callbacks.onLaunchingExternalUriScheme?.(controllerId, String(args[2] ?? ''));
		} else if (kind === 'execResult') {
			const reqId = Number(args[2] ?? 0);
			const cb = pendingExec.get(reqId);
			if (cb) {
				pendingExec.delete(reqId);
				cb(String(args[3] ?? 'null'));
			}
		}
	};

	const handleExecResult = (requestId: number, resultJson: string): void => {
		const cb = pendingExec.get(requestId);
		if (cb) {
			pendingExec.delete(requestId);
			cb(resultJson);
		}
	};

	const reset = (): void => {
		callbacks = {};
		for (const cb of pendingExec.values()) cb('null');
		pendingExec.clear();
	};

	return { adapter, handleHostEvent, handleExecResult, reset };
}

const wv2Bridge = createWorkerWebView2HostBridge();

function postStatus(pct: number, msg: string, meta?: string): void {
	postMsg({ type: 'status', pct, msg, meta });
}

function postDiag(): void {
	postMsg({ type: 'diag', diag: { ...diag } });
}

async function fetchAndDecodeMenuSnapshot(manifestUrl: string): Promise<HleSnapshot> {
	postStatus(6, 'Fetching Roblox Studio snapshot manifest...', manifestUrl);
	const tManifest0 = performance.now();
	const manifestRes = await fetch(manifestUrl, { cache: 'no-cache' });
	if (!manifestRes.ok) {
		throw new Error(`Snapshot manifest HTTP ${manifestRes.status} (${manifestUrl})`);
	}
	const manifest = (await manifestRes.json()) as HleSnapshotManifest & {
		chunkedCodec?: 'gzip-per-chunk';
		rawBytes?: number;
		bakedAt?: string;
	};
	diag.manifestMs = Math.round(performance.now() - tManifest0);
	if (
		!manifest ||
		(manifest.format !== 'HLE1' && manifest.format !== 'HLE2') ||
		!Array.isArray(manifest.chunks) ||
		manifest.chunks.length === 0
	) {
		throw new Error('Invalid HLE1/HLE2 snapshot manifest');
	}

	const baseDir = manifestUrl.slice(0, manifestUrl.lastIndexOf('/') + 1);
	const totalBytes =
		manifest.chunks.reduce((acc, c) => acc + (c.byteLength || 0), 0) || manifest.totalBytes || 0;
	const chunksTotal = manifest.chunks.length;
	const isGzipPerChunk = manifest.chunkedCodec === 'gzip-per-chunk';
	diag.totalBytes = totalBytes;
	diag.chunksTotal = chunksTotal;
	diag.rawBytes = manifest.rawBytes || 0;

	let cache: Cache | null = null;
	if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
		try {
			cache = await caches.open(CACHE_NAME);
		} catch {
			cache = null;
		}
	}

	const tFetch0 = performance.now();
	const chunkBuffers = new Array<Uint8Array>(chunksTotal);
	let nextChunkIdx = 0;
	const hw = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 4) : 4;
	const fetchConcurrency = Math.min(8, Math.max(4, hw), chunksTotal);
	const inflateGzipChunk = async (compressed: Uint8Array): Promise<Uint8Array> => {
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(compressed);
				controller.close();
			},
		});
		const out = await new Response(
			stream.pipeThrough(
				new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
			),
		).arrayBuffer();
		return new Uint8Array(out);
	};

	const fetchWorker = async (): Promise<void> => {
		while (true) {
			const idx = nextChunkIdx++;
			if (idx >= chunksTotal) return;
			const chunk = manifest.chunks[idx] as {
				name: string;
				byteLength: number;
				rawByteLength?: number;
				sha256?: string;
			};
			const baseChunkUrl = `${baseDir}${chunk.name}`;
			const chunkSha = typeof chunk.sha256 === 'string' && chunk.sha256.length > 0
				? chunk.sha256
				: undefined;
			const expectedCompressedLen = Number(chunk.byteLength) || 0;
			const expectedRawLen = Number(chunk.rawByteLength) || 0;
			const cacheBust = chunkSha
				? `sha=${chunkSha.slice(0, 12)}`
				: manifest.bakedAt
					? `v=${encodeURIComponent(manifest.bakedAt)}`
					: '';
			const fetchUrl = cacheBust ? `${baseChunkUrl}?${cacheBust}` : baseChunkUrl;
			const cacheKey = chunkSha ? `${baseChunkUrl}?sha256=${chunkSha}` : fetchUrl;

			let compressed: Uint8Array | null = null;
			let inflated: Uint8Array | null = null;
			let fromCache = false;

			if (cache) {
				try {
					const cachedRes = await cache.match(cacheKey);
					if (cachedRes && cachedRes.ok) {
						const candidate = new Uint8Array(await cachedRes.arrayBuffer());
						const sizeOk = expectedCompressedLen > 0
							? candidate.byteLength === expectedCompressedLen
							: candidate.byteLength > 0;
						if (sizeOk) {
							if (isGzipPerChunk) {
								try {
									const out = await inflateGzipChunk(candidate);
									if (expectedRawLen === 0 || out.byteLength === expectedRawLen) {
										compressed = candidate;
										inflated = out;
										fromCache = true;
									} else {
										cache.delete(cacheKey).catch(() => {});
									}
								} catch {
									cache.delete(cacheKey).catch(() => {});
								}
							} else {
								compressed = candidate;
								fromCache = true;
							}
						} else {
							cache.delete(cacheKey).catch(() => {});
						}
					}
				} catch {
					// Ignore CacheStorage errors.
				}
			}

			if (!compressed) {
				let lastErr: Error | null = null;
				for (let attempt = 0; attempt < 2; attempt++) {
					const fetched = await fetch(fetchUrl, attempt > 0 ? { cache: 'reload' } : undefined);
					if (!fetched.ok) {
						lastErr = new Error(`HTTP ${fetched.status} fetching snapshot chunk ${fetchUrl}`);
						continue;
					}
					const candidate = new Uint8Array(await fetched.arrayBuffer());
					if (expectedCompressedLen > 0 && candidate.byteLength !== expectedCompressedLen) {
						lastErr = new Error(
							`Snapshot chunk ${chunk.name} byteLength mismatch (got ${candidate.byteLength}, expected ${expectedCompressedLen})`,
						);
						continue;
					}
					if (isGzipPerChunk) {
						try {
							const out = await inflateGzipChunk(candidate);
							if (expectedRawLen > 0 && out.byteLength !== expectedRawLen) {
								lastErr = new Error(
									`Snapshot chunk ${chunk.name} rawByteLength mismatch (got ${out.byteLength}, expected ${expectedRawLen})`,
								);
								continue;
							}
							inflated = out;
						} catch (err) {
							lastErr = err instanceof Error ? err : new Error(String(err));
							continue;
						}
					}
					compressed = candidate;
					if (cache) {
						const toCache = new Response(candidate.slice(), {
							status: 200,
							headers: { 'Content-Type': 'application/octet-stream' },
						});
						cache.put(cacheKey, toCache).catch(() => {});
					}
					break;
				}
				if (!compressed) {
					throw lastErr ?? new Error(`Failed to fetch snapshot chunk ${fetchUrl}`);
				}
			}

			if (fromCache) diag.cacheHits += 1;
			diag.loadedBytes += compressed.byteLength;
			diag.chunksDone += 1;
			const frac = totalBytes > 0 ? diag.loadedBytes / totalBytes : diag.chunksDone / chunksTotal;
			postStatus(
				8 + Math.round(frac * 74),
				`Downloading Roblox Studio snapshot (${diag.chunksDone}/${chunksTotal} chunks)...`,
				`${formatMb(diag.loadedBytes)} / ${formatMb(totalBytes)} cacheHits=${diag.cacheHits}`,
			);
			chunkBuffers[idx] = isGzipPerChunk ? inflated! : compressed;
		}
	};
	await Promise.all(Array.from({ length: fetchConcurrency }, () => fetchWorker()));
	diag.fetchGunzipMs = Math.round(performance.now() - tFetch0);

	postStatus(86, 'Decompressing and decoding Roblox Studio snapshot...');
	const tDecode0 = performance.now();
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
				chunkBuffers[streamIdx] = new Uint8Array(0);
				streamIdx++;
				controller.enqueue(buf);
			},
		});
		const decompressed = await new Response(
			chunkStream.pipeThrough(
				new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
			),
		).arrayBuffer();
		chunkBuffers.length = 0;
		const rawBytes = new Uint8Array(decompressed);
		diag.rawBytes = rawBytes.byteLength;
		decoded = decodeHleSnapshot(rawBytes);
	} else {
		let total = 0;
		for (const buf of chunkBuffers) total += buf.byteLength;
		diag.rawBytes = total;
		decoded = decodeHleSnapshotFromChunks(chunkBuffers);
		chunkBuffers.length = 0;
	}
	diag.decodeMs = Math.round(performance.now() - tDecode0);
	return decoded;
}

interface WorkerInitPayload {
	origin: string;
	pathname: string;
	search: string;
	theme: string;
	qsgRenderLoop: string;
	useWasmHleEngine: boolean;
	disableAot: boolean;
	directPlaceLaunch: boolean;
	directOpeningLabel: string;
	hasPrebakedPlaceSnapshot: boolean;
	placeId: string | null;
	placeSlug: string | null;
	placeName: string | null;
	templateIndex: number | null;
	initialView: string | null;
	initialPanel: string | null;
	stageWidth: number;
	stageHeight: number;
}

const AOT_CACHE_STORAGE_NAME = 'vibeos-aot-wasm-v1';

interface AotPrefetchState {
	indexUrl: string;
	indexTextPromise: Promise<string | null>;
	rawByCacheKey: Map<string, Promise<Uint8Array | null>>;
	compiledDone: Promise<void>;
	cache: Cache | null;
}

interface AotPrefetchIndexPart {
	part?: number;
	url?: string;
}

interface AotPrefetchIndexEntry {
	name?: string;
	sha256?: string;
	url?: string;
	part?: number;
	parts?: AotPrefetchIndexPart[];
}

function startAotPrefetch(indexUrl: string): AotPrefetchState {
	const rawByCacheKey = new Map<string, Promise<Uint8Array | null>>();
	let resolvedCache: Cache | null = null;
	const state: AotPrefetchState = {
		indexUrl,
		indexTextPromise: Promise.resolve(null),
		rawByCacheKey,
		compiledDone: Promise.resolve(),
		cache: null,
	};

	const cachePromise =
		typeof caches !== 'undefined' && typeof caches.open === 'function'
			? caches.open(AOT_CACHE_STORAGE_NAME).catch(() => null)
			: Promise.resolve(null);

	state.indexTextPromise = (async () => {
		try {
			const res = await fetch(indexUrl, { cache: 'no-cache' });
			if (!res.ok) return null;
			return await res.text();
		} catch {
			return null;
		}
	})();

	state.compiledDone = (async () => {
		const [indexText, cache] = await Promise.all([state.indexTextPromise, cachePromise]);
		resolvedCache = cache;
		state.cache = cache;
		if (!indexText) return;

		let parsed: { modules?: AotPrefetchIndexEntry[] | Record<string, AotPrefetchIndexEntry> } | null = null;
		try {
			parsed = JSON.parse(indexText) as {
				modules?: AotPrefetchIndexEntry[] | Record<string, AotPrefetchIndexEntry>;
			};
		} catch {
			return;
		}
		const entries: AotPrefetchIndexEntry[] = !parsed || !parsed.modules
			? []
			: Array.isArray(parsed.modules)
				? parsed.modules
				: Object.values(parsed.modules);
		if (entries.length === 0) return;

		const baseDir = indexUrl.slice(0, indexUrl.lastIndexOf('/') + 1);
		const items: Array<{
			cacheKey: string;
			fetchUrl: string;
			isBrotli: boolean;
		}> = [];
		for (const entry of entries) {
			if (!entry || typeof entry.name !== 'string') continue;
			const parts = Array.isArray(entry.parts) && entry.parts.length > 0
				? entry.parts
				: typeof entry.url === 'string'
					? [{ part: entry.part ?? 0, url: entry.url }]
					: [];
			for (const p of parts) {
				if (!p || typeof p.url !== 'string') continue;
				const partIdx = p.part ?? 0;
				const rawUrl = p.url.startsWith('http') || p.url.startsWith('/') ? p.url : `${baseDir}${p.url}`;
				const isBrotli = p.url.toLowerCase().endsWith('.br');
				const fetchUrl = entry.sha256 ? `${rawUrl}?sha=${entry.sha256.slice(0, 12)}` : rawUrl;
				const cacheKey = entry.sha256 ? `${rawUrl}?sha256=${entry.sha256}&p=${partIdx}` : rawUrl;
				items.push({ cacheKey, fetchUrl, isBrotli });
			}
		}
		if (items.length === 0) return;

		const hostConc = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 4) : 4;
		const concurrency = Math.min(8, Math.max(4, hostConc), items.length);
		let nextIdx = 0;

		const fetchAndDecodeItem = async (item: { cacheKey: string; fetchUrl: string; isBrotli: boolean }): Promise<Uint8Array | null> => {
			if (resolvedCache) {
				try {
					const hit = await resolvedCache.match(item.cacheKey);
					if (hit && hit.ok) {
						const cachedRaw = new Uint8Array(await hit.arrayBuffer());
						if (cachedRaw.byteLength >= 8) {
							void WebAssembly.compile(cachedRaw as BufferSource).catch(() => {});
							return cachedRaw;
						}
					}
				} catch {
					// Fall through to network fetch.
				}
			}
			try {
				const res = await fetch(item.fetchUrl);
				if (!res.ok) return null;
				const wire = new Uint8Array(await res.arrayBuffer());
				if (wire.byteLength < 8) return null;
				const isRawWasm = wire[0] === 0x00 && wire[1] === 0x61 && wire[2] === 0x73 && wire[3] === 0x6d;
				const raw = item.isBrotli && !isRawWasm ? brotliDecode(wire) : wire;
				if (raw.byteLength < 8) return null;
				if (resolvedCache) {
					resolvedCache
						.put(
							item.cacheKey,
							new Response(raw.slice(), { headers: { 'Content-Type': 'application/wasm' } }),
						)
						.catch(() => {});
				}
				void WebAssembly.compile(raw as BufferSource).catch(() => {});
				return raw;
			} catch {
				return null;
			}
		};

		const resolvers: Array<(val: Uint8Array | null) => void> = [];
		for (const item of items) {
			let resolveRaw!: (val: Uint8Array | null) => void;
			const p = new Promise<Uint8Array | null>((resolve) => {
				resolveRaw = resolve;
			});
			rawByCacheKey.set(item.cacheKey, p);
			resolvers.push(resolveRaw);
		}

		const prefetchWorker = async (): Promise<void> => {
			while (true) {
				const idx = nextIdx++;
				if (idx >= items.length) return;
				resolvers[idx]!(await fetchAndDecodeItem(items[idx]!));
			}
		};
		await Promise.all(Array.from({ length: concurrency }, () => prefetchWorker()));
	})();

	return state;
}

function createAotCacheShim(prefetch: AotPrefetchState): Cache {
	return {
		async match(request: RequestInfo | URL): Promise<Response | undefined> {
			const key = typeof request === 'string'
				? request
				: request instanceof URL
					? request.href
					: request.url;
			if (prefetch.cache) {
				try {
					const hit = await prefetch.cache.match(key);
					if (hit && hit.ok) return hit;
				} catch {
					// Ignore cache read errors and check in-flight prefetch.
				}
			}
			const inflight = prefetch.rawByCacheKey.get(key);
			if (inflight) {
				const raw = await inflight;
				if (raw && raw.byteLength >= 8) {
					return new Response(raw.slice(), {
						status: 200,
						headers: { 'Content-Type': 'application/wasm' },
					});
				}
			}
			return undefined;
		},
		async put(request: RequestInfo | URL, response: Response): Promise<void> {
			if (prefetch.cache) {
				await prefetch.cache.put(request, response).catch(() => {});
			}
		},
		async delete(request: RequestInfo | URL): Promise<boolean> {
			return prefetch.cache ? prefetch.cache.delete(request).catch(() => false) : false;
		},
		async add(): Promise<void> {},
		async addAll(): Promise<void> {},
		async keys(): Promise<readonly Request[]> {
			return [];
		},
		async matchAll(): Promise<readonly Response[]> {
			return [];
		},
	} as unknown as Cache;
}

interface LastFbHashEntry {
	width: number;
	height: number;
	byteLength: number;
	source: string;
	h1: number;
	h2: number;
}

const lastFbHashes = new Map<number, LastFbHashEntry>();

function hashFramebufferRgba(rgba: Uint8ClampedArray): { h1: number; h2: number } {
	const u32Len = rgba.byteLength >>> 2;
	const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, u32Len);
	let h1 = 0x811c9dc5 >>> 0;
	let h2 = 0x9e3779b9 >>> 0;
	if (u32Len <= 2048) {
		for (let i = 0; i < u32Len; i++) {
			const v = u32[i]!;
			h1 = Math.imul(h1 ^ v, 0x01000193) >>> 0;
			h2 = Math.imul((h2 << 5 | h2 >>> 27) ^ v, 0x85ebca6b) >>> 0;
		}
	} else {
		const edge = 16;
		for (let i = 0; i < edge; i++) {
			const v = u32[i]!;
			h1 = Math.imul(h1 ^ v, 0x01000193) >>> 0;
			h2 = Math.imul((h2 << 5 | h2 >>> 27) ^ v, 0x85ebca6b) >>> 0;
		}
		const stride = Math.max(1, Math.floor((u32Len - edge * 2) / 1024));
		for (let i = edge; i < u32Len - edge; i += stride) {
			const v = u32[i]!;
			h1 = Math.imul(h1 ^ v, 0x01000193) >>> 0;
			h2 = Math.imul((h2 << 5 | h2 >>> 27) ^ v, 0x85ebca6b) >>> 0;
		}
		for (let i = u32Len - edge; i < u32Len; i++) {
			const v = u32[i]!;
			h1 = Math.imul(h1 ^ v, 0x01000193) >>> 0;
			h2 = Math.imul((h2 << 5 | h2 >>> 27) ^ v, 0x85ebca6b) >>> 0;
		}
	}
	return { h1, h2 };
}

function sendFramebufferCopy(
	hwnd: number,
	width: number,
	height: number,
	rgba: Uint8ClampedArray,
	source?: 'gdi' | 'present',
	force = false,
): void {
	const resolvedSource =
		source ?? hleKernelRef?.win32?.getWindow?.(hwnd)?.lastFramebufferSource;
	const sourceKey = resolvedSource ?? '';
	const { h1, h2 } = hashFramebufferRgba(rgba);
	if (!force) {
		const prev = lastFbHashes.get(hwnd);
		if (
			prev &&
			prev.width === width &&
			prev.height === height &&
			prev.byteLength === rgba.byteLength &&
			prev.source === sourceKey &&
			prev.h1 === h1 &&
			prev.h2 === h2
		) {
			return;
		}
	}
	lastFbHashes.set(hwnd, { width, height, byteLength: rgba.byteLength, source: sourceKey, h1, h2 });
	const copy = new Uint8ClampedArray(rgba.byteLength);
	copy.set(rgba);
	postMsg(
		{
			type: 'framebuffer',
			hwnd,
			width,
			height,
			rgba: copy,
			...(resolvedSource ? { source: resolvedSource } : {}),
		},
		[copy.buffer],
	);
}

function readMemU8Safe(mem: X86HleKernel['mem'], addr: number): number | null {
	try {
		return mem.readU8(addr) >>> 0;
	} catch {
		return null;
	}
}

function readMemU32Safe(mem: X86HleKernel['mem'], addr: number): number | null {
	try {
		return mem.readU32(addr) >>> 0;
	} catch {
		return null;
	}
}

function buildRuntimeDiagSnapshot(kernel: X86HleKernel) {
	const mainTid = kernel.threads.mainTid >>> 0;
	const resolveFn = (addr: number): string | null => {
		const a = addr >>> 0;
		if (!a) return null;
		try {
			const entry = kernel.imports.resolve(a);
			return entry ? `${entry.dll}!${entry.funcName}` : null;
		} catch {
			return null;
		}
	};
	const win32Any = kernel.win32 as unknown as {
		messageQueue?: Array<{
			hwnd?: number;
			message?: number;
			wParam?: number;
			lParam?: number;
			time?: number;
		}>;
		timers?: Map<string, { hwnd?: number; timerId?: number; id?: number; intervalMs?: number; elapseMs?: number; lastFiredMs?: number }>;
		waitHandles?: unknown;
		inCooperativeThread?: boolean;
		yieldCooperativeThread?: boolean;
		yieldMainThread?: boolean;
		hasSuspendedGuiThread?: boolean;
		callbackDepth?: number;
		netWakeSeq?: number;
		netWokenThreadIds?: Set<number>;
	};
	const kernelAny = kernel as unknown as {
		timers?: Map<string, { hwnd?: number; timerId?: number; id?: number; intervalMs?: number; lastFiredMs?: number }>;
		activeCoopMaxGuard?: number;
	};
	const mainEip = kernel.cpu.eip >>> 0;
	const mainThread = {
		eip: mainEip,
		fn: resolveFn(mainEip),
		lastError: (() => {
			try {
				return kernel.mem.getLastError() >>> 0;
			} catch {
				return null;
			}
		})(),
		waitingForMessage: Boolean(kernel.win32.waitingForMessage),
		waitHandleCount: Number(kernel.win32.waitHandleCount ?? 0),
		sleepUntilMs: Number(kernel.win32.sleepUntilMs ?? 0),
	};
	const allThreads = kernel.threads.listThreads();
	const thunkTable: Record<string, string> = {};
	if (mainThread.fn) thunkTable[`0x${mainEip.toString(16)}`] = mainThread.fn;
	const threads = allThreads.map((t) => {
		const eip = t.savedContext
			? (t.savedContext.eip >>> 0)
			: (t.tid >>> 0) === mainTid
				? mainEip
				: 0;
		const fn = resolveFn(eip);
		if (fn) thunkTable[`0x${eip.toString(16)}`] = fn;
		return {
			tid: t.tid >>> 0,
			eip,
			fn,
			lastError: t.lastError >>> 0,
			run: Boolean(t.running),
			susp: Boolean(t.suspended),
			term: Boolean(t.terminated),
			wait: t.waitBlockedHandle !== undefined ? (t.waitBlockedHandle >>> 0) : null,
			waits: t.waitBlockedHandles ? t.waitBlockedHandles.map((h) => h >>> 0) : null,
			until: t.waitBlockedUntilMs !== undefined ? Math.round(t.waitBlockedUntilMs) : null,
			sig: Boolean(t.recentlySignaled),
			wgl: Boolean(kernel.win32.hasActiveWglContext(t.tid)),
		};
	});
	const win70 = kernel.win32.getWindow(0x10070);
	const win10070 = win70
		? {
				hwnd: win70.hwnd >>> 0,
				visible: Boolean(win70.visible),
				width: win70.width,
				height: win70.height,
				needsPaint: Boolean(win70.needsPaint),
				hasUpdateRegion: Boolean(win70.hasUpdateRegion),
				parentHwnd: win70.parentHwnd >>> 0,
			}
		: null;
	const allWindows = kernel.win32.getAllWindows();
	const topLevelWindows = allWindows
		.filter((w) => (w.parentHwnd >>> 0) === 0)
		.map((w) => ({
			hwnd: w.hwnd >>> 0,
			visible: Boolean(w.visible),
			width: w.width,
			height: w.height,
			needsPaint: Boolean(w.needsPaint),
			title: w.text || '',
		}));
	const win10070ParentHwnd = win70 ? (win70.parentHwnd >>> 0) : 0;
	const win10070ParentObj = win10070ParentHwnd ? kernel.win32.getWindow(win10070ParentHwnd) : null;
	const win10070Parent = win10070ParentObj
		? {
				hwnd: win10070ParentObj.hwnd >>> 0,
				visible: Boolean(win10070ParentObj.visible),
				width: win10070ParentObj.width,
				height: win10070ParentObj.height,
				parentHwnd: win10070ParentObj.parentHwnd >>> 0,
				title: win10070ParentObj.text || '',
			}
		: null;
	const win10070Children = allWindows
		.filter((w) => (w.parentHwnd >>> 0) === 0x10070 || (win10070ParentHwnd !== 0 && (w.parentHwnd >>> 0) === win10070ParentHwnd))
		.map((w) => ({
			hwnd: w.hwnd >>> 0,
			parentHwnd: w.parentHwnd >>> 0,
			visible: Boolean(w.visible),
			width: w.width,
			height: w.height,
			needsPaint: Boolean(w.needsPaint),
			title: w.text || '',
		}));
	const msgQueue = Array.isArray(win32Any.messageQueue) ? win32Any.messageQueue : [];
	const msgQueue10070Count = msgQueue.filter((m) => ((m.hwnd ?? 0) >>> 0) === 0x10070).length;
	const msgQueueSample = msgQueue.slice(0, 20).map((m) => ({
		hwnd: (m.hwnd ?? 0) >>> 0,
		msg: (m.message ?? 0) >>> 0,
		wParam: (m.wParam ?? 0) >>> 0,
		lParam: (m.lParam ?? 0) >>> 0,
		time: m.time ?? 0,
	}));
	const serializeTimers = (map: Map<string, { hwnd?: number; timerId?: number; id?: number; intervalMs?: number; elapseMs?: number; lastFiredMs?: number }> | undefined) => {
		if (!map) return { size: 0, entries: [] as Array<Record<string, unknown>> };
		const entries: Array<Record<string, unknown>> = [];
		for (const [key, t] of map.entries()) {
			entries.push({
				key,
				hwnd: (t.hwnd ?? 0) >>> 0,
				id: ((t.timerId ?? t.id ?? 0) >>> 0),
				intervalMs: t.intervalMs ?? t.elapseMs ?? 0,
				lastFiredMs: t.lastFiredMs ?? 0,
			});
			if (entries.length >= 40) break;
		}
		return { size: map.size, entries };
	};
	const win32Timers = serializeTimers(win32Any.timers);
	const runnerTimers = serializeTimers(kernelAny.timers);
	let nextIdleDelayMs: number | string | null = null;
	try {
		const d = kernel.getNextIdleDelayMs();
		nextIdleDelayMs = Number.isFinite(d) ? d : String(d);
	} catch {
		nextIdleDelayMs = null;
	}
	const studioFlags = {
		deviceGlGate_0584f560: readMemU8Safe(kernel.mem, 0x0584f560),
		validate1x1Gate_0584f578: readMemU8Safe(kernel.mem, 0x0584f578),
		updateViewSkipGate_05b3c8ee: readMemU8Safe(kernel.mem, 0x05b3c8ee),
		focusActiveGate_0350fae8: readMemU32Safe(kernel.mem, 0x0350fae8),
		wglewArbCreateCtx_05bbccc8: readMemU8Safe(kernel.mem, 0x05bbccc8),
	};
	return {
		mainThread,
		threadCount: allThreads.length,
		thunkTable,
		threads,
		nowMs: Math.round(performance.now()),
		dateNowMs: Date.now(),
		nextIdleDelayMs,
		activeCoopMaxGuard: kernelAny.activeCoopMaxGuard ?? null,
		waitHandles: win32Any.waitHandles ?? null,
		schedFlags: {
			inCooperativeThread: Boolean(win32Any.inCooperativeThread),
			yieldCooperativeThread: Boolean(win32Any.yieldCooperativeThread),
			yieldMainThread: Boolean(win32Any.yieldMainThread),
			hasSuspendedGuiThread: Boolean(win32Any.hasSuspendedGuiThread),
			callbackDepth: win32Any.callbackDepth ?? 0,
			netWakeSeq: win32Any.netWakeSeq ?? 0,
			netWokenThreadIds: win32Any.netWokenThreadIds ? Array.from(win32Any.netWokenThreadIds) : [],
		},
		msgQueueLen: msgQueue.length,
		msgQueue10070Count,
		msgQueueSample,
		win32Timers,
		runnerTimers,
		guestWindowCount: allWindows.length,
		topLevelWindows,
		win10070,
		win10070Parent,
		win10070Children,
		studioFlags,
	};
}

function syncGraphicsDiagStats(kernel: X86HleKernel): void {
	try {
		diag.runtimeSnapshot = buildRuntimeDiagSnapshot(kernel);
		const gl2 = kernel.win32.graphics.getWebGL2Stats();
		diag.webgl2Stats = gl2;
		const egl = kernel.win32.libernt.win3d.getEglStats();
		diag.eglStats = egl;
		const gl2Any = gl2 as Record<string, unknown> | null;
		const eglAny = egl as unknown as Record<string, unknown> | null;
		const wglSwap =
			typeof gl2Any?.wglSwapBuffersCount === 'number'
				? gl2Any.wglSwapBuffersCount
				: typeof eglAny?.wglSwapBuffersCount === 'number'
					? eglAny.wglSwapBuffersCount
					: undefined;
		const glDraw =
			typeof gl2Any?.glDrawCount === 'number'
				? gl2Any.glDrawCount
				: typeof gl2Any?.drawCallCount === 'number'
					? gl2Any.drawCallCount
					: typeof eglAny?.drawCount === 'number'
						? eglAny.drawCount
						: undefined;
		const glClear =
			typeof gl2Any?.glClearCount === 'number'
				? gl2Any.glClearCount
				: typeof eglAny?.glClearCount === 'number'
					? eglAny.glClearCount
					: undefined;
		const missingWgl = Array.isArray(gl2Any?.missingWglProcs)
			? (gl2Any.missingWglProcs as string[])
			: Array.isArray(eglAny?.missingWglProcs)
				? (eglAny.missingWglProcs as string[])
				: undefined;
		diag.wglSwapBuffersCount = wglSwap;
		diag.glDrawCount = glDraw;
		diag.glClearCount = glClear;
		diag.missingWglProcs = missingWgl;
	} catch {
		// ignore
	}
}

function syncTreeStats(tree: { windows: Array<{ visible: boolean; title?: string; text?: string }> }): void {
	diag.windowCount = tree.windows.length;
	diag.visibleWindowCount = tree.windows.filter((w) => w.visible).length;
	diag.windowTitles = tree.windows.map((w) => w.text || w.title || '').filter((t) => t.length > 0);
}

async function bootWorker(init: WorkerInitPayload): Promise<void> {
	hostOrigin = init.origin;
	lastFbHashes.clear();
	const searchParams = new URLSearchParams(init.search);
	const useWasmHleEngine = init.useWasmHleEngine;
	const aotIndexUrl = `${STUDIO_BUNDLE_URL_PREFIX}aot/aot-index.json`;
	const aotPrefetch = !useWasmHleEngine && !init.disableAot ? startAotPrefetch(aotIndexUrl) : null;
	diag.engine = useWasmHleEngine ? 'wasm' : 'ts';
	diag.directPlaceState = init.directPlaceLaunch ? 'loading-prebaked' : 'idle';
	diag.stage = 'loading_snapshot';
	postDiag();

	try {
		const bundleResolver = createChunkedBundleResolver({
			routes: [
				{
					urlPrefix: STUDIO_BUNDLE_URL_PREFIX,
					bundleBaseUrl: STUDIO_BUNDLE_BASE_URL,
					bundleId: 'roblox-studio',
				},
			],
		});
		const memFs = createMemNtFs(bundleResolver, () => {
			diag.bundleFilesFetched += 1;
		});
		const ntKernel = new NtKernel(memFs);
		const ntInitPromise = ntKernel.init();
		const osWasmPromise = ensureOsWasmModulesInitialized().catch(() => null);
		const surfaceWasmPromise = initSurfaceWasmFromUrl('/vibedos-wasm/vibe-surface.wasm').catch(() => null);
		const vibeHlePromise = useWasmHleEngine ? loadVibeHleWasm(VIBE_HLE_WASM_URL) : Promise.resolve(null);
		const bundleManifestPromise = bundleResolver.getManifest(STUDIO_BUNDLE_BASE_URL).catch((err) => {
			console.warn('[vibestudio-worker] failed to load Roblox Studio bundle manifest:', err);
			return null;
		});
		const authenticatedUser = await probeAuthenticatedStudioUser(
			(url, reqInit) => fetch(url, reqInit),
			hostOrigin,
		);
		const snapshotPlan = resolveStudioSnapshotPlan({
			snapshotParam: searchParams.get('snapshot'),
			user: authenticatedUser,
		});
		diag.authMode = snapshotPlan.authMode;
		diag.authenticatedUser = snapshotPlan.user;
		diag.snapshotUrl = snapshotPlan.manifestUrl;

		let usedPrebakedPlaceSnapshot = false;
		const fetchSnapshotWithFallback = async (): Promise<HleSnapshot> => {
			if (
				init.directPlaceLaunch &&
				init.hasPrebakedPlaceSnapshot &&
				init.placeId &&
				/^\d+$/.test(init.placeId)
			) {
				const placeManifestUrl = `${STUDIO_BUNDLE_URL_PREFIX}place-snapshots/${init.placeId}/studio-place-${init.placeId}.manifest.json`;
				try {
					diag.snapshotUrl = placeManifestUrl;
					diag.directPlaceState = 'loading-prebaked';
					const snap = await fetchAndDecodeMenuSnapshot(placeManifestUrl);
					usedPrebakedPlaceSnapshot = true;
					return snap;
				} catch {
					diag.chunksDone = 0;
					diag.chunksTotal = 0;
					diag.loadedBytes = 0;
					diag.totalBytes = 0;
					diag.rawBytes = 0;
					diag.cacheHits = 0;
					diag.snapshotUrl = snapshotPlan.manifestUrl;
				}
			}
			if (init.directPlaceLaunch) {
				diag.directPlaceState = 'opening-from-startpage';
			}
			try {
				return await fetchAndDecodeMenuSnapshot(snapshotPlan.manifestUrl);
			} catch (primaryErr) {
				if (!snapshotPlan.fallbackManifestUrl) throw primaryErr;
				diag.chunksDone = 0;
				diag.chunksTotal = 0;
				diag.loadedBytes = 0;
				diag.totalBytes = 0;
				diag.rawBytes = 0;
				diag.cacheHits = 0;
				diag.snapshotUrl = snapshotPlan.fallbackManifestUrl;
				diag.authMode = 'menu-manual';
				return await fetchAndDecodeMenuSnapshot(snapshotPlan.fallbackManifestUrl);
			}
		};

		const [, osWasmResult, surfaceWasmResult, vibeHleExports, decodedSnapshot, bundleManifest] =
			await Promise.all([
				ntInitPromise,
				osWasmPromise,
				surfaceWasmPromise,
				vibeHlePromise,
				fetchSnapshotWithFallback(),
				bundleManifestPromise,
			]);
		diag.snapshotStage = decodedSnapshot.header?.stage ?? 'unknown';
		diag.wasmSurfaceLoaded = surfaceWasmResult !== null;
		diag.wasmHleLoaded = vibeHleExports !== null;

		const DEFERRED_PLUGIN_PREFIXES = ['builtinplugins/', 'builtinstandaloneplugins/'] as const;
		let deferredPluginsMounted = false;
		if (bundleManifest) {
			const studioRootPosix = ntKernel.objectManager.windowsToPosix('C:\\RobloxStudio');
			const appDataGlobalSettingsPosix = ntKernel.objectManager.windowsToPosix(
				'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml',
			);
			diag.bundleFilesIndexed = memFs.mountBundleManifest(
				bundleManifest,
				studioRootPosix,
				appDataGlobalSettingsPosix,
				DEFERRED_PLUGIN_PREFIXES,
			);
			const pluginSummary = inspectManifestStudioPlugins(bundleManifest);
			diag.builtInPluginsIndexed = pluginSummary.builtInPlugins.length;
			diag.standalonePluginsIndexed = pluginSummary.standalonePlugins.length;
			diag.hasRibbonXml = pluginSummary.hasRibbonXml;
			mountStudioPluginsFn = (): number => {
				if (deferredPluginsMounted) return 0;
				deferredPluginsMounted = true;
				const added = memFs.mountDeferredPrefixes(
					bundleManifest,
					studioRootPosix,
					DEFERRED_PLUGIN_PREFIXES,
				);
				diag.bundleFilesIndexed += added;
				return added;
			};
			void bundleResolver.resolveUrl(`${STUDIO_BUNDLE_URL_PREFIX}ssl/cacert.pem`).catch(() => {});
		}

		{
			const isDark = init.theme.toLowerCase() === 'dark';
			const uiTheme = isDark ? 'Dark' : 'Light';
			const appsUseLightTheme = isDark ? 0 : 1;
			ntKernel.registry.setValue(
				'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
				'AppsUseLightTheme',
				{ type: 4, data: appsUseLightTheme },
			);
			const globalSettingsXml =
				'<roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:noNamespaceSchemaLocation="http://www.roblox.com/roblox.xsd" version="4">\n' +
				'\t<External>null</External>\n' +
				'\t<External>nil</External>\n' +
				'\t<Item class="RenderSettings" referent="RBX0">\n' +
				'\t\t<Properties>\n' +
				'\t\t\t<token name="GraphicsMode">4</token>\n' +
				'\t\t</Properties>\n' +
				'\t</Item>\n' +
				'\t<Item class="Studio" referent="RBX1">\n' +
				'\t\t<Properties>\n' +
				`\t\t\t<string name="UI Theme">${uiTheme}</string>\n` +
				'\t\t</Properties>\n' +
				'\t</Item>\n' +
				'</roblox>\n';
			await memFs.writeFile(
				ntKernel.objectManager.windowsToPosix('C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml'),
				globalSettingsXml,
			);
			await memFs.writeFile(
				ntKernel.objectManager.windowsToPosix('C:\\RobloxStudio\\GlobalSettings_13.xml'),
				globalSettingsXml,
			);
		}

		if (osWasmResult) {
			const values = Object.values(osWasmResult);
			diag.osWasmTotal = values.length;
			diag.osWasmLoaded = values.filter(Boolean).length;
		}

		postStatus(92, 'Restoring RobloxStudioBeta.exe (PE32) snapshot...');
		diag.stage = 'restoring';
		postDiag();
		const tRestore0 = performance.now();

		const hostWebGL2 = isHostWebGL2Available();
		const qtLoggingRules = 'qt.scenegraph.*=true;qt.quick.*=true;qt.qpa.gl=true';
		const runtimeEnv: Record<string, string> = {
			QSG_INFO: '1',
			QT_LOGGING_RULES: qtLoggingRules,
		};
		if (hostWebGL2) {
			runtimeEnv.QT_OPENGL = 'angle';
			runtimeEnv.QSG_RENDER_LOOP = init.qsgRenderLoop || 'threaded';
			runtimeEnv.QML_FORCE_THREADED_RENDERER = '1';
		}

		const kernelOptions: X86HleRunOptions & { cpuCount?: number } = {
			kernel: ntKernel,
			commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe"',
			pid: 1200,
			compatProfile: 'win10',
			jitTiering: useWasmHleEngine ? 'interp-only' : 'eager',
			jitDeferJs: false,
			memoryMb: useWasmHleEngine ? 16 : 256,
			maxMemoryMb: 1536,
			cpuCount: 4,
			env: runtimeEnv,
			netTransport: createFetchWinNetTransport((url, reqInit) => {
				const outInit: RequestInit = { ...reqInit };
				try {
					const parsed = new URL(url, hostOrigin);
					if (parsed.origin === hostOrigin) outInit.credentials = 'include';
				} catch {
					// keep default credentials
				}
				return fetch(url, outInit);
			}),
			webView2HostAdapter: wv2Bridge.adapter,
			callbacks: {
				onStdout: (text) => {
					if (text) {
						for (const rawLine of text.split(/\r?\n/)) {
							const line = rawLine.trim();
							if (!line) continue;
							recordGuestLog(line);
							postMsg({ type: 'guest-log', line });
						}
					}
				},
				onStderr: (text) => {
					if (text) {
						for (const rawLine of text.split(/\r?\n/)) {
							const line = rawLine.trim();
							if (!line) continue;
							recordGuestLog(line);
							postMsg({ type: 'guest-log', line, isStderr: true });
						}
					}
				},
				onFileDialog: async (req) => {
					const res = await callHostRpc<{ winPath: string | null; name?: string; bytes?: ArrayBuffer } | null>(
						'fileDialog',
						req,
					);
					if (!res) return null;
					if (res.bytes && res.winPath) {
						const posixPath = ntKernel.objectManager.windowsToPosix(res.winPath);
						await memFs.writeFileBytes(posixPath, new Uint8Array(res.bytes));
					}
					return res.winPath;
				},
				onBrowseFolder: () => callHostRpc<string | null>('browseFolder'),
				onShellExecute: (req) => {
					diag.lastShellExecute = {
						verb: req.verb,
						file: req.file,
						parameters: req.parameters,
					};
					void callHostRpc('shellExecute', req).catch(() => {});
					return true;
				},
				onWindowTreeUpdate: (tree) => {
					syncTreeStats(tree);
					postMsg({ type: 'window-tree', tree });
					const loginModalVisible = Boolean(findStudioLoginModalWindow(tree.windows));
					if (
						(!snapshotPlan.autoLogin || !loginModalVisible) &&
						tree.windows.some((w) => w.visible && w.parentHwnd === 0)
					) {
						postMsg({ type: 'loader', action: 'dismiss', force: false });
					}
				},
				onFramebufferUpdate: (hwnd, width, height, rgba) => {
					diag.framebufferUpdates += 1;
					diag.lastFramebuffer = { hwnd, width, height };
					sendFramebufferCopy(hwnd, width, height, rgba);
				},
				onExit: (exitCode) => {
					diag.exited = true;
					diag.exitCode = exitCode;
					postDiag();
				},
			},
		};

		const hleKernel = new X86HleKernel(kernelOptions);
		hleKernelRef = hleKernel;

		hleKernel.win32.setHostCursorTarget(null, (ev) => {
			const raw = ev.rule?.cursorValue || '';
			const commaIdx = raw.lastIndexOf(',');
			const nativeKw = (commaIdx >= 0 ? raw.slice(commaIdx + 1) : raw).trim() || 'default';
			if (!nativeKw.includes('url(') && nativeKw !== 'none') {
				postMsg({ type: 'cursor', cursor: nativeKw });
			}
		});

		let wasmEngine: WasmHleEngine | null = null;
		if (useWasmHleEngine) {
			if (!vibeHleExports) {
				throw new Error(`WASM engine required for ${init.pathname} but ${VIBE_HLE_WASM_URL} did not load`);
			}
			const snapshotMemMb = Math.ceil((decodedSnapshot.header?.mem?.byteLength ?? 0) / (1024 * 1024));
			const initialWasmMb = Math.min(1024, Math.max(320, snapshotMemMb));
			wasmEngine = new WasmHleEngine(vibeHleExports, initialWasmMb, 1024);
			wasmEngine.attachToKernel(hleKernel, { registerFastHle: true });
			wasmEngineRef = wasmEngine;
		}

		await hleKernel.win32.gdi.fontsReady();
		restoreX86HleSnapshot(hleKernel, decodedSnapshot, {
			queueActivation: true,
			emitCallbacks: false,
		});
		if (!useWasmHleEngine) {
			hleKernel.cpu.jit.hotThreshold = 24;
		}
		if (decodedSnapshot.pageChunks) decodedSnapshot.pageChunks.length = 0;
		decodedSnapshot.pageBlob = new Uint8Array(0);
		decodedSnapshot.bitmapBlob = new Uint8Array(0);
		if (decodedSnapshot.heapBlob) decodedSnapshot.heapBlob = new Uint8Array(0);
		for (const [k, v] of Object.entries(runtimeEnv)) {
			hleKernel.win32.env.set(k.toUpperCase(), v);
		}
		const studioCwdPosix = ntKernel.objectManager.windowsToPosix('C:\\RobloxStudio');
		const kernelCwdRef = hleKernel as unknown as {
			mountedCwdWin: string | null;
			mountedCwdPosix: string | null;
		};
		kernelCwdRef.mountedCwdWin = 'C:\\RobloxStudio';
		kernelCwdRef.mountedCwdPosix = studioCwdPosix;
		if (wasmEngine) {
			wasmEngine.invalidateCode();
			wasmEngine.registerFastThunksFromRegistry(hleKernel.imports);
		}
		if (hostWebGL2) {
			enableStudioOpenGLViewportFlags(hleKernel.mem);
			enableStudioRespectHostQsgRenderLoopFlags(hleKernel.mem);
		}
		enableStudioDefaultDockLayoutFlags(hleKernel.mem);
		enableStudioLocalCoreScriptsFlag(hleKernel.mem);

		const origDispatch = hleKernel.win32.dispatch.bind(hleKernel.win32);
		hleKernel.win32.dispatch = async function (cpu, thunkAddr) {
			const entry = hleKernel.imports.resolve(thunkAddr);
			if (entry && (entry.funcName === 'OutputDebugStringA' || entry.funcName === 'OutputDebugStringW')) {
				const strPtr = hleKernel.mem.readU32(cpu.regs[4] + 4);
				if (strPtr) {
					const line = (
						entry.funcName === 'OutputDebugStringW'
							? hleKernel.mem.readWString(strPtr)
							: hleKernel.mem.readCString(strPtr)
					).trim();
					if (line) {
						recordGuestLog(line);
						const isPlugin = /plugin|toolbox|assetmanager|gst|dock/i.test(line);
						if (isPlugin) {
							pluginLogs.push(line);
							if (pluginLogs.length > 200) pluginLogs.shift();
						}
						startPageResumeRef?.onGuestLog(line);
						postMsg({ type: 'guest-log', line, isPlugin });
					}
				}
			}
			return origDispatch(cpu, thunkAddr);
		};

		unregisterTestModeRef = onRobloxTestModeLaunch((event) => {
			postMsg({ type: 'test-mode-launch', event });
		});

		const restoredTree = hleKernel.getWindowTreeSnapshot();
		syncTreeStats(restoredTree);
		postMsg({ type: 'window-tree', tree: restoredTree });
		for (const win of hleKernel.win32.getAllWindows()) {
			if (win.framebuffer && win.width > 0 && win.height > 0) {
				sendFramebufferCopy(win.hwnd, win.width, win.height, win.framebuffer, win.lastFramebufferSource, true);
			}
		}

		const autoOpenBaseplateForAction =
			!init.directPlaceLaunch &&
			!usedPrebakedPlaceSnapshot &&
			Boolean(init.initialView || init.initialPanel);
		const restoredHasLoginModal = Boolean(findStudioLoginModalWindow(restoredTree.windows));
		if (snapshotPlan.autoLogin && restoredHasLoginModal) {
			const displayName = snapshotPlan.user?.displayName || snapshotPlan.user?.name || 'Roblox';
			postStatus(96, `Signing in to Roblox Studio as ${displayName}...`, `userId=${snapshotPlan.user?.id ?? 0}`);
		} else if ((init.directPlaceLaunch || autoOpenBaseplateForAction) && !usedPrebakedPlaceSnapshot) {
			postStatus(95, init.directOpeningLabel, `placeId=${init.placeId ?? ''}`);
		} else {
			diag.directPlaceState = init.directPlaceLaunch ? 'ready' : 'idle';
			postMsg({ type: 'loader', action: 'dismiss', force: true });
		}

		const bindAotNow = (): Promise<void> | null => {
			if (!aotPrefetch) return null;
			const aotFetchImpl: typeof fetch = async (input, reqInit) => {
				const url = typeof input === 'string'
					? input
					: input instanceof URL
						? input.href
						: input.url;
				if (url === aotIndexUrl || url.endsWith('/aot/aot-index.json')) {
					const text = await aotPrefetch.indexTextPromise;
					if (text !== null) {
						return new Response(text, {
							status: 200,
							headers: { 'Content-Type': 'application/json' },
						});
					}
				}
				return fetch(input, reqInit);
			};
			return bindStudioAotModules({
				indexUrl: aotIndexUrl,
				loadedModules: hleKernel.win32.loadedModules,
				mem: hleKernel.mem,
				attachModule: (mod) => hleKernel.cpu.jit.attachAotModule(mod),
				fetchImpl: aotFetchImpl,
				cacheStorage: createAotCacheShim(aotPrefetch),
			}).then((aotRes) => {
				diag.aotModulesLoaded = aotRes.modulesLoaded;
				diag.aotBlocksCount = aotRes.blocksCount;
				postDiag();
			});
		};
		const aotBindPromise = bindAotNow();
		if (aotBindPromise) {
			await Promise.race([
				aotBindPromise,
				new Promise<void>((resolve) => setTimeout(resolve, 120)),
			]);
		}

		diag.resumeMs = Math.round(performance.now() - tRestore0);
		diag.stage = 'running';
		syncGraphicsDiagStats(hleKernel);
		postMsg({
			type: 'ready',
			usedPrebakedPlaceSnapshot,
			restoredHasLoginModal,
			autoLogin: snapshotPlan.autoLogin,
			user: snapshotPlan.user,
			diag: { ...diag },
		});

		hleKernel.stepLoop({
			maxInstructionsPerFrame: 4_000_000,
			maxWallMs: 32,
			bootMaxInstructionsPerFrame: 4_000_000,
			bootMaxWallMs: 40,
			frameIntervalMs: 0,
			onExit: (result: X86HleRunResult) => {
				startPageResumeRef?.stop();
				diag.exited = true;
				diag.exitCode = result.exitCode;
				diag.instructions = result.instructions;
				diag.stage = 'exited';
				postDiag();
			},
			onError: (err: unknown) => {
				startPageResumeRef?.stop();
				diag.stage = 'error';
				diag.error = err instanceof Error ? err.message : String(err);
				postDiag();
			},
		});

		startPageResumeRef = createStudioStartPageResumeController({
			kernel: hleKernel,
			prebakedAuthenticated:
				diag.authMode === 'guest-prebaked-auth' || diag.snapshotStage === 'authenticated',
			getFramebufferUpdates: () => diag.framebufferUpdates,
			onStateChange: (st) => {
				diag.startPageResume = st;
				postDiag();
			},
			log: (msg) => {
				postMsg({ type: 'guest-log', line: msg });
			},
		});
		diag.startPageResume = startPageResumeRef.getState();
		startPageResumeRef.start();

		if (init.stageWidth > 0 && init.stageHeight > 0) {
			scheduleHostResize(0, init.stageWidth, init.stageHeight);
		}

		// Deep-link IDE view/panel driver for /studiowin/view/<tab> and /studiowin/<panel>.
		// Sends real mouse/keyboard input to RobloxStudioBeta.exe's top-level window (no fake UI).
		const RIBBON_TAB_COORDS: Record<string, { x: number; y: number }> = {
			home: { x: 255, y: 13 },
			model: { x: 318, y: 13 },
			test: { x: 378, y: 13 },
			view: { x: 436, y: 13 },
			plugins: { x: 506, y: 13 },
			avatar: { x: 506, y: 13 },
			ui: { x: 318, y: 13 },
		};
		// Coordinates from RobloxStudioRibbon.xml <TabPage name="View"> -> <Group name="Show">
		// (Ribbon content band y=26..106 on the top-level Roblox Studio window).
		const VIEW_PANEL_COORDS: Record<string, { x: number; y: number }> = {
			explorer: { x: 36, y: 62 },
			properties: { x: 96, y: 62 },
			toolbox: { x: 176, y: 64 },
			output: { x: 276, y: 42 },
			scripts: { x: 276, y: 64 },
			debugger: { x: 380, y: 42 },
		};
		const applyInitialLaunchAction = (): void => {
			if (diag.initialActionApplied || diag.stage !== 'running') return;
			const viewKey = init.initialView?.toLowerCase() ?? '';
			const panelKey = init.initialPanel?.toLowerCase() ?? '';
			if (!viewKey && !panelKey) return;

			const tree = hleKernel.getWindowTreeSnapshot();
			const mainWin =
				tree.windows.find((w) => w.parentHwnd === 0 && w.visible && /roblox studio/i.test(w.text || '')) ??
				tree.windows.find((w) => w.parentHwnd === 0 && w.visible);
			if (!mainWin) return;
			const hwnd = mainWin.hwnd;

			const clickMain = (x: number, y: number, delayMs = 0): void => {
				const run = () => {
					hleKernel.win32.yieldMainThread = true;
					hleKernel.injectMouseEvent(hwnd, 'move', x, y, 0);
					hleKernel.injectMouseEvent(hwnd, 'ldown', x, y, 1);
					setTimeout(() => {
						hleKernel.win32.yieldMainThread = true;
						hleKernel.injectMouseEvent(hwnd, 'lup', x, y, 0);
					}, 60);
				};
				if (delayMs > 0) setTimeout(run, delayMs);
				else run();
			};
			const tapKey = (vk: number, delayMs = 0): void => {
				const run = () => {
					hleKernel.win32.yieldMainThread = true;
					hleKernel.injectKeyEvent(hwnd, 'down', vk, 0);
					setTimeout(() => {
						hleKernel.win32.yieldMainThread = true;
						hleKernel.injectKeyEvent(hwnd, 'up', vk, 0);
					}, 60);
				};
				if (delayMs > 0) setTimeout(run, delayMs);
				else run();
			};

			if (panelKey === 'play') {
				diag.initialActionApplied = true;
				diag.initialActionTarget = 'panel:play';
				postDiag();
				const msg = `[vibestudio-worker] applying initial panel=play (F5) on 0x${hwnd.toString(16)}`;
				console.info(msg);
				postMsg({ type: 'guest-log', line: msg });
				tapKey(0x74 /* VK_F5 */, 400);
				return;
			}
			if (panelKey) {
				const viewTab = RIBBON_TAB_COORDS.view;
				const panelBtn = VIEW_PANEL_COORDS[panelKey];
				diag.initialActionApplied = true;
				diag.initialActionTarget = `panel:${panelKey}`;
				postDiag();
				const msg = `[vibestudio-worker] applying initial panel=${panelKey} via VIEW tab (${viewTab.x},${viewTab.y}) + button (${panelBtn ? `${panelBtn.x},${panelBtn.y}` : 'none'}) on 0x${hwnd.toString(16)}`;
				console.info(msg);
				postMsg({ type: 'guest-log', line: msg });
				clickMain(viewTab.x, viewTab.y, 400);
				if (panelBtn) {
					clickMain(panelBtn.x, panelBtn.y, 1100);
				}
				return;
			}
			const tabCoord = RIBBON_TAB_COORDS[viewKey];
			if (tabCoord) {
				diag.initialActionApplied = true;
				diag.initialActionTarget = `view:${viewKey}`;
				postDiag();
				const msg = `[vibestudio-worker] applying initial view=${viewKey} via real Ribbon tab click (${tabCoord.x},${tabCoord.y}) on 0x${hwnd.toString(16)}`;
				console.info(msg);
				postMsg({ type: 'guest-log', line: msg });
				clickMain(tabCoord.x, tabCoord.y, 400);
			}
		};

		// Direct-to-map zero-flash launch: when using the Start Page snapshot for a
		// direct /studiowin/<placeId|slug> route, keep #studio-loader opaque over
		// #studio-stage, trigger the real template click on the Start Page QQuickView
		// (0x10078 or 0x10074), and reveal only after the IDE / 3D viewport paints
		// (with a safe fallback timeout).
		if ((init.directPlaceLaunch || autoOpenBaseplateForAction) && !usedPrebakedPlaceSnapshot) {
			const baselineWindows = diag.windowCount;
			let ideReadyFbBaseline: number | null = null;
			let clickTriggered = false;
			let revealed = false;
			let qmlPollAttempts = 0;
			const maxQmlPollAttempts = 60;
			const findStartPageQmlWindow = () => {
				const tree = hleKernel.getWindowTreeSnapshot();
				return (
					tree.windows.find((w) => w.visible && (w.parentHwnd ?? 0) !== 0 && w.hwnd === 0x10078) ??
					tree.windows.find((w) => w.visible && (w.parentHwnd ?? 0) !== 0 && w.hwnd === 0x10074) ??
					tree.windows.find((w) => w.visible && w.hwnd === 0x10078) ??
					tree.windows.find((w) => w.visible && w.hwnd === 0x10074) ??
					null
				);
			};
			const revealDirectPlace = (reason: string): void => {
				if (revealed) return;
				revealed = true;
				diag.directPlaceState = 'ready';
				postDiag();
				const msg = `[vibestudio-worker] revealing direct place stage (${reason})`;
				console.info(msg);
				postMsg({ type: 'guest-log', line: msg });
				postMsg({ type: 'loader', action: 'dismiss', force: true });
				if (reason !== 'missing-qml-window') {
					applyInitialLaunchAction();
				}
			};
			const fallbackRevealTimer = setTimeout(() => {
				revealDirectPlace('timeout');
			}, 180_000);
			const pollReady = (): void => {
				if (revealed || diag.stage !== 'running') {
					clearTimeout(fallbackRevealTimer);
					return;
				}
				const ideLogReady = guestLogs.some((line) =>
					/RobloxIDEDoc::activate|openPlaceSessionConfigWithStream\s*-\s*end|RobloxMainWindow::showTabWidgets/i.test(line),
				);
				const hasPlaceTitle = diag.windowTitles.some((t) => /\bPlace\d+\b/i.test(t));
				const newIdeWindow = diag.windowCount >= Math.max(10, baselineWindows + 1) && (ideLogReady || hasPlaceTitle);
				if (ideLogReady && ideReadyFbBaseline === null) {
					ideReadyFbBaseline = diag.framebufferUpdates;
				}
				if (
					newIdeWindow ||
					(ideReadyFbBaseline !== null && diag.framebufferUpdates >= ideReadyFbBaseline + 2)
				) {
					clearTimeout(fallbackRevealTimer);
					revealDirectPlace(newIdeWindow ? 'ide-window' : 'ide-log-painted');
					return;
				}
				setTimeout(pollReady, 250);
			};
			const tryTriggerTemplateClick = (): void => {
				if (clickTriggered || revealed || diag.stage !== 'running') return;
				const qmlWin = findStartPageQmlWindow();
				const resumeStatus = startPageResumeRef?.getState().status ?? 'skipped-already-painted';
				const resumeReady =
					resumeStatus === 'triggered' ||
					resumeStatus === 'skipped-already-painted' ||
					resumeStatus === 'error';
				if (!qmlWin || (!resumeReady && qmlPollAttempts < 40)) {
					qmlPollAttempts += 1;
					if (qmlPollAttempts < maxQmlPollAttempts) {
						setTimeout(tryTriggerTemplateClick, 250);
						return;
					}
					if (!qmlWin) {
						clearTimeout(fallbackRevealTimer);
						revealDirectPlace('missing-qml-window');
						return;
					}
				}
				clickTriggered = true;
				const idx = init.templateIndex !== null && init.templateIndex >= 0
					? init.templateIndex
					: 0;
				const col = idx % 7;
				const row = Math.floor(idx / 7);
				const cardX = 205 + col * 172;
				const cardY = 220 + row * 226;
				const qmlHwnd = qmlWin.hwnd;
				const msg = `[vibestudio-worker] directPlaceLaunch clicking template idx=${idx} at (${cardX},${cardY}) on 0x${qmlHwnd.toString(16)} (placeId=${init.placeId ?? 'unknown'}, slug=${init.placeSlug ?? 'none'})`;
				console.info(msg);
				postMsg({ type: 'guest-log', line: msg });
				hleKernel.win32.yieldMainThread = true;
				hleKernel.injectMouseEvent(qmlHwnd, 'move', cardX, cardY, 0);
				hleKernel.injectMouseEvent(qmlHwnd, 'ldown', cardX, cardY, 1);
				setTimeout(() => {
					hleKernel.win32.yieldMainThread = true;
					hleKernel.injectMouseEvent(qmlHwnd, 'lup', cardX, cardY, 0);
					pollReady();
				}, 80);
			};
			setTimeout(tryTriggerTemplateClick, 1500);
		} else if (init.initialView || init.initialPanel) {
			if (usedPrebakedPlaceSnapshot) {
				setTimeout(() => applyInitialLaunchAction(), 600);
			} else {
				const pollActionReady = (): void => {
					if (diag.initialActionApplied || diag.stage !== 'running') return;
					const ideLogReady = guestLogs.some((line) =>
						/RobloxIDEDoc::activate|openPlaceSessionConfigWithStream\s*-\s*end|RobloxMainWindow::showTabWidgets/i.test(line),
					);
					if (ideLogReady) {
						applyInitialLaunchAction();
						return;
					}
					setTimeout(pollActionReady, 500);
				};
				setTimeout(pollActionReady, 1000);
			}
		}

		const updateInstr = () => {
			if (diag.stage === 'running' && hleKernelRef) {
				try {
					diag.instructions = hleKernelRef.cpu.instructionCount;
					const jitStats = hleKernelRef.cpu.jit.getStats();
					diag.aotModulesLoaded = jitStats.aotModulesLoaded ?? diag.aotModulesLoaded;
					diag.aotInsns = jitStats.aotInsns ?? 0;
					const totalJit = (jitStats.jitInsns ?? 0) + (jitStats.interpInsns ?? 0);
					diag.aotHitPct = totalJit > 0
						? Math.round((diag.aotInsns / totalJit) * 10000) / 100
						: 0;
					syncGraphicsDiagStats(hleKernelRef);
				} catch {
					// ignore
				}
				postDiag();
				setTimeout(updateInstr, 500);
			}
		};
		setTimeout(updateInstr, 500);
	} catch (err) {
		diag.stage = 'error';
		diag.error = err instanceof Error ? err.message : String(err);
		postDiag();
		postStatus(100, `Studio load failed: ${diag.error}`);
	}
}

async function handleRpc(id: number, method: string, args: unknown[]): Promise<void> {
	const kernel = hleKernelRef;
	try {
		let result: unknown = null;
		switch (method) {
			case 'getWindowTree':
				result = kernel ? kernel.getWindowTreeSnapshot() : { windows: [] };
				break;
			case 'getBakeState':
				result = kernel
					? {
							guiEip: kernel.cpu.eip >>> 0,
							exited: kernel.win32.exited,
							exitCode: kernel.win32.exitCode,
							cachedGfxMode: kernel.mem.readU32(0x05cb8b04),
							msgQueueLen: Array.isArray(kernel.win32.messageQueue)
								? kernel.win32.messageQueue.length
								: 0,
							instructionCount: kernel.cpu.instructionCount,
							runtimeSnapshot: buildRuntimeDiagSnapshot(kernel),
						}
					: null;
				break;
			case 'getEglStats':
				result = kernel ? kernel.win32.libernt.win3d.getEglStats() : null;
				break;
			case 'getWebGL2Stats':
				result = kernel ? kernel.win32.graphics.getWebGL2Stats() : null;
				break;
			case 'getWasmStats':
				if (wasmEngineRef) {
					const fb = wasmEngineRef.getFramebufferView();
					result = {
						totalBursts: wasmEngineRef.totalBursts,
						totalWasmInsns: wasmEngineRef.totalWasmInsns,
						totalFastHleHits: wasmEngineRef.totalFastHleHits,
						totalJsHleExits: wasmEngineRef.totalJsHleExits,
						totalFaultExits: wasmEngineRef.totalFaultExits,
						totalFbUpdates: wasmEngineRef.totalFbUpdates,
						fbWidth: fb.width,
						fbHeight: fb.height,
						fbPtr: fb.ptr,
						fbByteLen: fb.byteLen,
					};
				}
				break;
			case 'exportHleSnapshot': {
				if (!kernel) throw new Error('Kernel not ready');
				const bytes = encodeHleSnapshot(saveX86HleSnapshot(kernel));
				postMsg({ type: 'rpc-result', id, ok: true, result: bytes }, [bytes.buffer]);
				return;
			}
			case 'triggerStartPageResume':
				result = startPageResumeRef ? await startPageResumeRef.triggerNow(Boolean(args[0])) : null;
				break;
			case 'refreshTemplateModel':
				result = startPageResumeRef ? await startPageResumeRef.refreshTemplateModel(args[0] !== false) : null;
				break;
			case 'getGuestInputState':
				result = kernel ? kernel.win32.getMouseInputState() : null;
				break;
			case 'mountStudioPlugins':
				result = mountStudioPluginsFn ? mountStudioPluginsFn() : 0;
				postDiag();
				break;
			case 'getGuestLogs':
				result = guestLogs.slice();
				break;
			case 'getPluginLogs':
				result = pluginLogs.slice();
				break;
			case 'deliverAuthCallback': {
				if (!kernel) {
					result = { delivered: false, reason: 'kernel-not-ready' };
					break;
				}
				const loc = String(args[0] ?? '');
				const controllerId = typeof args[1] === 'number' ? args[1] : undefined;
				if (controllerId !== undefined) {
					const wv = kernel.win32.webview2.getWebViewByControllerId(controllerId);
					if (wv) {
						kernel.win32.webview2.dispatchNavigationStarting(wv.addr, kernel.mem, loc, false, true);
					}
				}
				const delivery = deliverRobloxStudioAuthCallback(kernel, loc);
				diag.lastOAuthDelivery = { ...delivery, callbackPrefix: loc.split('?')[0] };
				postDiag();
				result = delivery;
				break;
			}
			default:
				throw new Error(`Unknown worker RPC method: ${method}`);
		}
		postMsg({ type: 'rpc-result', id, ok: true, result });
	} catch (err) {
		postMsg({
			type: 'rpc-result',
			id,
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		});
	}
}

type PendingResizeRequest = { hwnd: number; width: number; height: number };
let pendingResize: PendingResizeRequest | null = null;
let resizeFlushInFlight = false;

function flushResizeRenderState(kernel: X86HleKernel, dirtyWindows?: number[]): void {
	const tree = kernel.getWindowTreeSnapshot();
	syncTreeStats(tree);
	postMsg({ type: 'window-tree', tree });
	const dirtySet = dirtyWindows && dirtyWindows.length > 0 ? new Set(dirtyWindows) : null;
	for (const win of kernel.win32.getAllWindows()) {
		if (!win.visible || !win.framebuffer || win.width <= 0 || win.height <= 0) continue;
		if (dirtySet && !dirtySet.has(win.hwnd)) continue;
		sendFramebufferCopy(win.hwnd, win.width, win.height, win.framebuffer, win.lastFramebufferSource);
	}
}

async function flushPendingResize(): Promise<void> {
	if (resizeFlushInFlight) return;
	resizeFlushInFlight = true;
	try {
		while (pendingResize !== null) {
			const kernel = hleKernelRef;
			if (!kernel) {
				pendingResize = null;
				break;
			}
			const req = pendingResize;
			pendingResize = null;
			// Prioritize resize over any in-progress cooperative frame.
			kernel.win32.yieldMainThread = true;
			if (req.hwnd !== 0) {
				await kernel.resizeWindow(req.hwnd, req.width, req.height);
			} else {
				await kernel.resizePrimaryWindow(req.width, req.height);
			}
			// If another resize arrived while this one ran, immediately coalesce to it.
			if (pendingResize !== null) {
				flushResizeRenderState(kernel);
				continue;
			}
			// Pump a short synchronous paint slice so WM_PAINT renders the new size immediately.
			let dirtyWindows: number[] | undefined;
			try {
				const frame = await kernel.runFrame(2_000_000, 12);
				dirtyWindows = frame.dirtyWindows;
			} catch {
				// Best-effort immediate paint; stepLoop will report fatal errors.
			}
			flushResizeRenderState(kernel, dirtyWindows);
		}
	} finally {
		resizeFlushInFlight = false;
	}
}

function scheduleHostResize(hwnd: number, width: number, height: number): void {
	const w = Math.max(0, Math.round(width));
	const h = Math.max(0, Math.round(height));
	if (w <= 0 || h <= 0) return;
	pendingResize = { hwnd: hwnd >>> 0, width: w, height: h };
	if (hleKernelRef) {
		hleKernelRef.win32.yieldMainThread = true;
	}
	void flushPendingResize();
}

workerScope.addEventListener('message', (ev: MessageEvent<unknown>) => {
	const msg = ev.data as Record<string, unknown> | null;
	if (!msg || typeof msg.type !== 'string') return;
	const kernel = hleKernelRef;

	switch (msg.type) {
		case 'init':
			void bootWorker(msg.payload as WorkerInitPayload);
			break;
		case 'mouse':
			if (kernel) {
				kernel.win32.yieldMainThread = true;
				kernel.injectMouseEvent(
					Number(msg.hwnd),
					msg.kind as 'move' | 'ldown' | 'lup' | 'rdown' | 'rup' | 'mdown' | 'mup' | 'ldblclk' | 'rdblclk' | 'wheel',
					Number(msg.x),
					Number(msg.y),
					Number(msg.buttons ?? 0),
					typeof msg.wheelDelta === 'number' ? msg.wheelDelta : undefined,
				);
			}
			break;
		case 'wheel':
			if (kernel) {
				kernel.win32.yieldMainThread = true;
				kernel.injectMouseEvent(
					Number(msg.hwnd),
					'wheel',
					Number(msg.x),
					Number(msg.y),
					Number(msg.buttons ?? 0),
					Number(msg.wheelDelta ?? 0),
				);
			}
			break;
		case 'key':
			if (kernel) {
				kernel.win32.yieldMainThread = true;
				kernel.injectKeyEvent(
					Number(msg.hwnd),
					msg.kind as 'down' | 'up' | 'char',
					Number(msg.keyCode),
					Number(msg.lParam ?? 0),
				);
			}
			break;
		case 'command':
			kernel?.injectCommand(
				Number(msg.hwnd),
				Number(msg.id),
				Number(msg.notifyCode ?? 0),
				Number(msg.controlHwnd ?? 0),
			);
			break;
		case 'close':
			if (typeof msg.hwnd === 'number' && msg.hwnd !== 0) {
				kernel?.injectClose(msg.hwnd);
			} else {
				unregisterTestModeRef?.();
				startPageResumeRef?.stop();
				wv2Bridge.reset();
				kernel?.dispose();
			}
			break;
		case 'tab-select':
			if (kernel) void kernel.injectTabSelect(Number(msg.hwnd), Number(msg.index));
			break;
		case 'resize':
			if (kernel) {
				const w = Number(msg.width);
				const h = Number(msg.height);
				const hwnd = typeof msg.hwnd === 'number' ? msg.hwnd : 0;
				scheduleHostResize(hwnd, w, h);
			}
			break;
		case 'focus':
			if (kernel && typeof msg.hwnd === 'number' && msg.hwnd !== 0) {
				kernel.win32.focusHwnd = msg.hwnd;
			}
			break;
		case 'timer':
			if (kernel) {
				if (typeof msg.hwnd === 'number') {
					kernel.injectTimer(msg.hwnd, Number(msg.timerId ?? 1), Number(msg.nowMs ?? Date.now()));
				} else {
					kernel.tickTimers(Number(msg.nowMs ?? Date.now()));
				}
			}
			break;
		case 'menu-open':
			if (kernel) {
				void kernel.win32.handleMenuOpen(
					Number(msg.hwnd),
					Number(msg.hmenu),
					Number(msg.subMenu),
					Number(msg.index),
				);
			}
			break;
		case 'webview2-event':
			if (Array.isArray(msg.args)) wv2Bridge.handleHostEvent(msg.args);
			break;
		case 'webview2-exec-result':
			wv2Bridge.handleExecResult(Number(msg.requestId), String(msg.resultJson ?? 'null'));
			break;
		case 'host-rpc-result': {
			const pending = pendingHostRpcs.get(Number(msg.id));
			if (pending) {
				pendingHostRpcs.delete(Number(msg.id));
				if (msg.ok) pending.resolve(msg.result);
				else pending.reject(new Error(String(msg.error ?? 'Host RPC failed')));
			}
			break;
		}
		case 'rpc':
			void handleRpc(Number(msg.id), String(msg.method ?? ''), Array.isArray(msg.args) ? msg.args : []);
			break;
	}
});
