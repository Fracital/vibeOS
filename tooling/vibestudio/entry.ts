// Standalone browser entry for https://roblox.in.net/studiowin.
// Boots the real vibeOS X86HleKernel + NtKernel + Win32HtmlRenderer in the
// browser and resumes the real prebaked RobloxStudioBeta.exe (PE32) HLE1 menu
// snapshot. Zero fake UI, zero vibeOS desktop chrome.

import {
	createChunkedBundleResolver,
	type ChunkedBundleManifest,
} from '../../src/dom/chunkedAppBundle';
import { NtKernel } from '../../src/nt/ntoskrnl';
import type { NtFsLike, NtFsStat } from '../../src/nt/types';
import type { DirectListingFs, DirectVfsEntry } from '../../src/nt/x86hle/directVfs';
import { bindStudioAotModules } from '../../src/nt/x86hle/aotWasmLoader';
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
import { initSurfaceWasmFromUrl } from '../../src/nt/x86hle/surfaceWasm';
import {
	loadVibeHleWasm,
	VIBE_HLE_WASM_URL,
	WasmHleEngine,
} from '../../src/nt/x86hle/wasmHleEngine';
import {
	deliverRobloxStudioAuthCallback,
	onRobloxTestModeLaunch,
	type RobloxAuthDeliveryResult,
	type RobloxStudioTestModeLaunchEvent,
} from '../../src/nt/x86hle/robloxAuthPipe';
import {
	handoffStudioPlaceToWebClient,
	type RobloxClientHandoffResult,
} from '../../src/nt/x86hle/robloxClientHandoff';
import { inspectManifestStudioPlugins } from '../../src/nt/x86hle/robloxStudioPlugins';
import {
	getInteractiveBootConfig,
	X86HleKernel,
	type X86HleRunResult,
} from '../../src/nt/x86hle/runner';
import { createFetchWinNetTransport } from '../../src/nt/x86hle/winNet';
import {
	enableStudioDefaultDockLayoutFlags,
	enableStudioLocalCoreScriptsFlag,
} from '../../src/nt/x86hle/robloxDockLayout';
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
import {
	enableStudioOpenGLViewportFlags,
	enableStudioRespectHostQsgRenderLoopFlags,
	isHostWebGL2Available,
} from '../../src/nt/x86hle/webgl2Bridge';
import { createStompWebView2Host } from '../../src/nt/x86hle/webview2';
import {
	createEmbeddedStageResizeSync,
	Win32HtmlRenderer,
	type EmbeddedStageResizeResult,
} from '../../src/nt/x86hle/htmlRenderer';
import '../../src/nt/x86hle/hwndDomBridge.css';

const STUDIO_BUNDLE_BASE_URL = '/roblox-studio';
const STUDIO_BUNDLE_URL_PREFIX = '/roblox-studio/';
const CACHE_NAME = 'vibestudio-snapshot-v2';
export const VIBESTUDIO_BUILD_ID = 'vibestudio-auth-snapshot-2026-12-24';

interface DiagState {
	buildId: string;
	workerActive?: boolean;
	snapshotUrl: string;
	snapshotStage: string;
	authMode: StudioAuthMode;
	authenticatedUser: StudioAuthenticatedUser | null;
	autoLoginTriggered: boolean;
	launchConfig?: {
		placeId: string | null;
		placeSlug: string | null;
		placeName: string | null;
		templateIndex: number | null;
		initialView: string | null;
		initialPanel: string | null;
		directPlaceLaunch: boolean;
	} | null;
	directPlaceState?: 'idle' | 'loading-prebaked' | 'opening-from-startpage' | 'ready';
	initialActionApplied: boolean;
	initialActionTarget: string | null;
	aotModulesLoaded: number;
	aotBlocksCount: number;
	aotInsns: number;
	aotHitPct: number;
	crossOriginIsolated: boolean;
	hasSharedArrayBuffer: boolean;
	hasCacheStorage: boolean;
	stage: string;
	error: string | null;
	chunksDone: number;
	chunksTotal: number;
	loadedBytes: number;
	totalBytes: number;
	rawBytes: number;
	cacheHits: number;
	decodeMs: number;
	fetchGunzipMs?: number;
	manifestMs?: number;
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
	lastResize: EmbeddedStageResizeResult | null;
	instructions: number;
	exited: boolean;
	exitCode: number | null;
	windowTitles: string[];
	webgl2Stats?: ReturnType<X86HleKernel['win32']['graphics']['getWebGL2Stats']>;
	eglStats?: ReturnType<X86HleKernel['win32']['libernt']['win3d']['getEglStats']> | null;
	wglSwapBuffersCount?: number;
	glDrawCount?: number;
	glClearCount?: number;
	missingWglProcs?: string[];
	lastShellExecute: { verb: string; file: string; parameters: string } | null;
	lastOAuthDelivery: (RobloxAuthDeliveryResult & { status?: number; callbackPrefix?: string }) | null;
	lastTestModeHandoff: {
		ok: boolean;
		stage: string;
		instanceId: string;
		task: string | null;
		localPlaceFile: string | null;
		roomId?: string;
		place?: string;
		instanceCount?: number;
		playFrameUrl?: string;
		usedFallbackPlace?: boolean;
		error?: string;
	} | null;
	bundleFilesIndexed: number;
	bundleFilesFetched: number;
	builtInPluginsIndexed: number;
	standalonePluginsIndexed: number;
	hasRibbonXml: boolean;
	guestLogs: string[];
	pluginLogs: string[];
	webView2Navigations: Array<{ controllerId: number; guestUrl: string; iframeUrl: string }>;
	startPageResume?: StartPageResumeState | null;
	triggerStartPageResume?: (force?: boolean) => Promise<StartPageResumeState>;
	refreshTemplateModel?: (force?: boolean) => Promise<void>;
	getGuestInputState?: () => ReturnType<X86HleKernel['win32']['getMouseInputState']>;
	getWindowTree?: () => ReturnType<X86HleKernel['getWindowTreeSnapshot']>;
	getWebGL2Stats?: () => ReturnType<X86HleKernel['win32']['graphics']['getWebGL2Stats']>;
	getEglStats?: () => ReturnType<X86HleKernel['win32']['libernt']['win3d']['getEglStats']>;
	getWasmStats?: () => {
		totalBursts: number;
		totalWasmInsns: number;
		totalFastHleHits: number;
		totalJsHleExits: number;
		totalFaultExits: number;
		totalFbUpdates: number;
		fbWidth: number;
		fbHeight: number;
		fbPtr: number;
		fbByteLen: number;
	} | null;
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

	const encoder = new TextEncoder();
	const decoder = new TextDecoder();

	return {
		mountBundleManifest(
			manifest: ChunkedBundleManifest,
			rootPosix: string,
			appDataGlobalSettingsPosix?: string,
			excludePrefixes?: readonly string[],
		): number {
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
				if (normalizedExcludes.some((prefix) => relLower.startsWith(prefix))) {
					continue;
				}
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
		mountDeferredPrefixes(
			manifest: ChunkedBundleManifest,
			rootPosix: string,
			includePrefixes: readonly string[],
		): number {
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
				if (!normalizedIncludes.some((prefix) => relLower.startsWith(prefix))) {
					continue;
				}
				const bundleUrl = `${STUDIO_BUNDLE_URL_PREFIX}${rel}`;
				registerBundlePath(`${root}/${rel}`, bundleUrl, entry.size);
				count += 1;
			}
			return count;
		},
		async readFile(path: string): Promise<string> {
			const bytes = await this.readFileBytes(path);
			return decoder.decode(bytes);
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
					const childKey = prefix + lower;
					if (!deleted.has(childKey)) {
						names.set(lower, orig);
					}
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
			if (bundleFiles.has(key) || bundleDirChildren.has(key)) {
				deleted.add(key);
			}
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
			if (f) {
				return {
					size: f.data.byteLength,
					mtimeMs: f.mtime,
					isDirectory: false,
					isFile: true,
				};
			}
			if (dirs.has(key)) {
				return {
					size: 0,
					mtimeMs: Date.now(),
					isDirectory: true,
					isFile: false,
				};
			}
			if (!deleted.has(key)) {
				const bundled = bundleFiles.get(key);
				if (bundled) {
					return {
						size: bundled.size,
						mtimeMs: 0,
						isDirectory: false,
						isFile: true,
					};
				}
				if (bundleDirChildren.has(key)) {
					return {
						size: 0,
						mtimeMs: 0,
						isDirectory: true,
						isFile: false,
					};
				}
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

async function fetchAndDecodeMenuSnapshot(
	manifestUrl: string,
	diag: DiagState,
	onStatus: (pct: number, msg: string, meta?: string) => void,
): Promise<HleSnapshot> {
	onStatus(6, 'Fetching Roblox Studio snapshot manifest...', manifestUrl);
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

	// Bound concurrent chunk downloads and inflations so at most 6 compressed chunks
	// sit in memory at once while building the ordered chunk array.
	const tFetch0 = performance.now();
	const chunkBuffers = new Array<Uint8Array>(chunksTotal);
	let nextChunkIdx = 0;
	const fetchConcurrency = Math.min(6, chunksTotal);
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
										console.warn(
											'[vibestudio] evicting stale cached chunk %s (rawByteLength %d != %d)',
											chunk.name,
											out.byteLength,
											expectedRawLen,
										);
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
							console.warn(
								'[vibestudio] evicting stale cached chunk %s (byteLength %d != %d)',
								chunk.name,
								candidate.byteLength,
								expectedCompressedLen,
							);
							cache.delete(cacheKey).catch(() => {});
						}
					}
				} catch {
					// Ignore CacheStorage errors and fall through to network fetch.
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
			onStatus(
				8 + Math.round(frac * 74),
				`Downloading Roblox Studio snapshot (${diag.chunksDone}/${chunksTotal} chunks)...`,
				`${formatMb(diag.loadedBytes)} / ${formatMb(totalBytes)} cacheHits=${diag.cacheHits}`,
			);
			chunkBuffers[idx] = isGzipPerChunk ? inflated! : compressed;
		}
	};
	await Promise.all(Array.from({ length: fetchConcurrency }, () => fetchWorker()));
	diag.fetchGunzipMs = Math.round(performance.now() - tFetch0);

	onStatus(86, 'Decompressing and decoding HLE1 snapshot...');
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

export async function bootRobloxStudio(): Promise<void> {
	const stageEl = document.getElementById('studio-stage');
	const loaderEl = document.getElementById('studio-loader');
	const statusEl = document.getElementById('studio-status');
	const fillEl = document.getElementById('studio-progress-fill');
	const metaEl = document.getElementById('studio-meta');

	const rawLaunch = (window as unknown as { __VIBESTUDIO_LAUNCH__?: Record<string, unknown> })
		.__VIBESTUDIO_LAUNCH__;
	const launchConfig = {
		placeId: rawLaunch?.placeId != null && String(rawLaunch.placeId).trim() !== ''
			? String(rawLaunch.placeId).trim()
			: null,
		placeSlug: typeof rawLaunch?.placeSlug === 'string' && rawLaunch.placeSlug.trim() !== ''
			? rawLaunch.placeSlug.trim()
			: null,
		placeName: typeof rawLaunch?.placeName === 'string' && rawLaunch.placeName.trim() !== ''
			? rawLaunch.placeName.trim()
			: null,
		templateIndex: typeof rawLaunch?.templateIndex === 'number' && Number.isFinite(rawLaunch.templateIndex)
			? Math.trunc(rawLaunch.templateIndex)
			: null,
		initialView: typeof rawLaunch?.initialView === 'string' && rawLaunch.initialView.trim() !== ''
			? rawLaunch.initialView.trim()
			: null,
		initialPanel: typeof rawLaunch?.initialPanel === 'string' && rawLaunch.initialPanel.trim() !== ''
			? rawLaunch.initialPanel.trim()
			: null,
		directPlaceLaunch: Boolean(rawLaunch?.directPlaceLaunch),
	};
	const directPlaceLaunch = launchConfig.directPlaceLaunch;
	const directOpeningLabel = launchConfig.placeName
		? `Opening ${launchConfig.placeName}...`
		: launchConfig.placeId
			? `Opening Place ${launchConfig.placeId}...`
			: 'Opening Roblox Place...';
	let loaderReleaseAllowed = !directPlaceLaunch;
	let usedPrebakedPlaceSnapshot = false;
	if (directPlaceLaunch && typeof document !== 'undefined') {
		document.documentElement.dataset.directPlaceLaunch = '1';
		if (loaderEl) loaderEl.hidden = false;
	}

	const setStatus = (pct: number, msg: string, meta?: string): void => {
		if (fillEl) fillEl.style.width = `${Math.max(4, Math.min(100, pct))}%`;
		if (statusEl) statusEl.textContent = directPlaceLaunch && pct < 99 ? directOpeningLabel : msg;
		if (metaEl && meta !== undefined) metaEl.textContent = meta;
	};

	const dismissLoader = (force = false): void => {
		if (!force && !loaderReleaseAllowed) return;
		loaderReleaseAllowed = true;
		if (typeof document !== 'undefined') {
			delete document.documentElement.dataset.directPlaceLaunch;
		}
		if (loaderEl) loaderEl.hidden = true;
	};

	const searchParams = new URLSearchParams(window.location.search);
	const engineParam = searchParams.get('engine')?.toLowerCase() ?? '';
	const globalEngine = String(
		(window as unknown as Record<string, unknown>).__VIBESTUDIO_ENGINE__ ?? '',
	).toLowerCase();
	const pathLower = window.location.pathname.toLowerCase();
	const isDefinitiveStudioRoute =
		(pathLower === '/studio' || pathLower.startsWith('/studio/')) &&
		!pathLower.startsWith('/studiowin') &&
		!pathLower.startsWith('/studiomac');
	const useWasmHleEngine =
		engineParam === 'wasm' ||
		(engineParam !== 'ts' && (globalEngine === 'wasm' || isDefinitiveStudioRoute));

	const diag: DiagState = {
		buildId: VIBESTUDIO_BUILD_ID,
		workerActive: false,
		snapshotUrl: '',
		snapshotStage: '',
		authMode: 'guest-prebaked-auth',
		authenticatedUser: null,
		autoLoginTriggered: false,
		launchConfig,
		directPlaceState: directPlaceLaunch ? 'loading-prebaked' : 'idle',
		initialActionApplied: false,
		initialActionTarget: null,
		aotModulesLoaded: 0,
		aotBlocksCount: 0,
		aotInsns: 0,
		aotHitPct: 0,
		crossOriginIsolated: Boolean(window.crossOriginIsolated),
		hasSharedArrayBuffer: typeof SharedArrayBuffer === 'function',
		hasCacheStorage: typeof caches !== 'undefined',
		stage: 'init',
		error: null,
		chunksDone: 0,
		chunksTotal: 0,
		loadedBytes: 0,
		totalBytes: 0,
		rawBytes: 0,
		cacheHits: 0,
		decodeMs: 0,
		osWasmLoaded: 0,
		osWasmTotal: 0,
		engine: useWasmHleEngine ? 'wasm' : 'ts',
		wasmHleLoaded: false,
		wasmSurfaceLoaded: false,
		resumeMs: 0,
		windowCount: 0,
		visibleWindowCount: 0,
		framebufferUpdates: 0,
		lastFramebuffer: null,
		lastResize: null,
		instructions: 0,
		exited: false,
		exitCode: null,
		windowTitles: [],
		lastShellExecute: null,
		lastOAuthDelivery: null,
		lastTestModeHandoff: null,
		bundleFilesIndexed: 0,
		bundleFilesFetched: 0,
		builtInPluginsIndexed: 0,
		standalonePluginsIndexed: 0,
		hasRibbonXml: false,
		guestLogs: [],
		pluginLogs: [],
		webView2Navigations: [],
	};
	(window as unknown as Record<string, unknown>).__RBX_STUDIO_RUNTIME__ = diag;
	(window as unknown as Record<string, unknown>).__vibeStudioDiag = diag;

	if (!stageEl) {
		diag.stage = 'error';
		diag.error = 'Missing #studio-stage container element';
		return;
	}
	stageEl.dataset.buildId = VIBESTUDIO_BUILD_ID;

	const useWorker = searchParams.get('worker') !== '0' && typeof Worker !== 'undefined';
	if (useWorker) {
		diag.workerActive = true;
		const workerUrl = new URL('./vibestudio-worker.js', import.meta.url);
		workerUrl.searchParams.set('v', VIBESTUDIO_BUILD_ID);
		const worker = new Worker(workerUrl.href, { type: 'module' });
		const renderer = new Win32HtmlRenderer(stageEl, {
			theme: 'win10',
			osProfile: 'win10',
			embedded: true,
			autoInjectStyles: true,
			enableAudio: false,
			onTitleChange: (title) => {
				if (title) document.title = title;
			},
		});

		let latestTree: { windows: Array<{ hwnd: number; parentHwnd: number; visible: boolean; title?: string; text?: string; children?: unknown[] }> } = { windows: [] };
		let nextRpcId = 1;
		const pendingRpcs = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
		const callWorkerRpc = <T = unknown>(method: string, ...args: unknown[]): Promise<T> => {
			const id = nextRpcId++;
			return new Promise<T>((resolve, reject) => {
				pendingRpcs.set(id, { resolve: (v) => resolve(v as T), reject });
				worker.postMessage({ type: 'rpc', id, method, args });
			});
		};

		const syncTreeStatsLocal = (tree: typeof latestTree): void => {
			latestTree = tree;
			diag.windowCount = tree.windows.length;
			diag.visibleWindowCount = tree.windows.filter((w) => w.visible).length;
			diag.windowTitles = tree.windows
				.map((w) => w.text || w.title || '')
				.filter((t) => t.length > 0);
		};

		const showStandaloneToastW = (summary: string, body: string): void => {
			try {
				window.dispatchEvent(
					new CustomEvent('vibeos:notify', {
						detail: { summary, body, appName: 'Roblox Studio', urgency: 'normal' },
					}),
				);
			} catch {
				// ignore
			}
			if (typeof document === 'undefined' || !document.body) return;
			const toast = document.createElement('div');
			toast.setAttribute('role', 'status');
			toast.style.cssText =
				'position:fixed;right:16px;bottom:16px;z-index:100000;max-width:340px;padding:10px 14px;border-radius:6px;background:rgba(20,22,27,0.94);color:#f7f7f8;border:1px solid #3f3f46;box-shadow:0 8px 24px rgba(0,0,0,0.45);font:500 12px/1.4 sans-serif;';
			const strong = document.createElement('div');
			strong.style.fontWeight = '600';
			strong.textContent = summary;
			const msg = document.createElement('div');
			msg.style.opacity = '0.88';
			msg.textContent = body;
			toast.append(strong, msg);
			document.body.appendChild(toast);
			setTimeout(() => toast.remove(), 4500);
		};

		const hasUserActW = (kind: 'file' | 'folder'): boolean => {
			const nav = navigator as Navigator & { userActivation?: { isActive?: boolean } };
			if (nav.userActivation && nav.userActivation.isActive !== true) {
				showStandaloneToastW(
					kind === 'folder' ? 'Folder picker blocked' : 'File picker blocked',
					'Click inside the Studio window before opening a file dialog.',
				);
				return false;
			}
			return true;
		};

		const pickBrowserFileW = async (
			req: { mode: 'open' | 'save'; title?: string; defaultFile?: string; defaultExt?: string; filters?: ReadonlyArray<{ name: string; patterns: readonly string[] }> },
		): Promise<{ winPath: string; bytes?: ArrayBuffer } | null> => {
			if (!hasUserActW('file')) return null;
			const sanitizeName = (raw: string): string =>
				raw.replace(/^.*[\\/]/, '').replace(/[^A-Za-z0-9._ -]/g, '_') || 'place.rbxl';
			const docsWinDir = 'C:\\Users\\user\\Documents';
			if (req.mode === 'save') {
				const base = sanitizeName(
					req.defaultFile || (req.defaultExt ? `untitled.${req.defaultExt.replace(/^\./, '')}` : 'untitled.rbxl'),
				);
				return { winPath: `${docsWinDir}\\${base}` };
			}
			const acceptExts: string[] = [];
			for (const f of req.filters ?? []) {
				for (const p of f.patterns ?? []) {
					const m = p.match(/(\.[A-Za-z0-9]+)$/);
					if (m && !acceptExts.includes(m[1])) acceptExts.push(m[1]);
				}
			}
			const winWithPicker = window as Window & {
				showOpenFilePicker?: (opts?: { multiple?: boolean; types?: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<Array<{ getFile(): Promise<File> }>>;
			};
			let pickedFile: File | null = null;
			if (typeof winWithPicker.showOpenFilePicker === 'function') {
				try {
					const handles = await winWithPicker.showOpenFilePicker({
						multiple: false,
						...(acceptExts.length > 0
							? { types: [{ description: 'Roblox Files', accept: { 'application/octet-stream': acceptExts } }] }
							: {}),
					});
					pickedFile = handles[0] ? await handles[0].getFile() : null;
				} catch {
					return null;
				}
			} else if (typeof document !== 'undefined' && document.body) {
				pickedFile = await new Promise<File | null>((resolve) => {
					const input = document.createElement('input');
					input.type = 'file';
					if (acceptExts.length > 0) input.accept = acceptExts.join(',');
					input.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
					let done = false;
					const finish = (file: File | null) => {
						if (done) return;
						done = true;
						window.removeEventListener('focus', onFocusBack);
						input.remove();
						resolve(file);
					};
					const onFocusBack = () => {
						setTimeout(() => finish(input.files?.[0] ?? null), 300);
					};
					input.addEventListener('change', () => finish(input.files?.[0] ?? null));
					input.addEventListener('cancel', () => finish(null));
					window.addEventListener('focus', onFocusBack);
					document.body.appendChild(input);
					input.click();
				});
			}
			if (!pickedFile) return null;
			const bytes = await pickedFile.arrayBuffer();
			const safeName = sanitizeName(pickedFile.name);
			return { winPath: `${docsWinDir}\\${safeName}`, bytes };
		};

		const rewriteWebView2UrlW = (rawUrl: string): string => {
			try {
				const parsed = new URL(rawUrl);
				if (/^(?:[a-z0-9-]+\.)?roblox\.com$/i.test(parsed.hostname)) {
					return `${window.location.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
				}
			} catch {
				// keep non-URL schemes intact
			}
			return rawUrl;
		};
		const STUDIO_OAUTH_RE = /^https?:\/\/(?:[a-z0-9-]+\.)?roblox\.in\.net\/oauth\/v1\/authorize(?:\?|$|#)/i;
		const runOAuthAuthorizeW = (targetUrl: string, source: 'ShellExecute' | 'WebView2', controllerId?: number): void => {
			void (async () => {
				try {
					const parsed = new URL(targetUrl);
					const res = await fetch(`${parsed.origin}/oauth/v1/authorizations`, {
						method: 'POST',
						headers: { 'Content-Type': 'text/plain' },
						body: JSON.stringify(Object.fromEntries(parsed.searchParams)),
						credentials: 'include',
						redirect: 'manual',
					});
					let loc = res.headers.get('location')?.trim() ?? '';
					if (!loc && res.ok) {
						const body = await res.json().catch(() => null);
						if (typeof body?.location === 'string') loc = body.location.trim();
					}
					if (!loc) {
						diag.lastOAuthDelivery = { delivered: false, status: res.status, reason: 'missing-oauth-location' };
						return;
					}
					const delivery = await callWorkerRpc<RobloxAuthDeliveryResult>('deliverAuthCallback', loc, controllerId);
					diag.lastOAuthDelivery = { ...delivery, status: res.status, callbackPrefix: loc.split('?')[0] };
				} catch (err) {
					diag.lastOAuthDelivery = { delivered: false, reason: err instanceof Error ? err.message : String(err) };
					console.error('[vibestudio] OAuth authorize error (via=%s):', source, err);
				}
			})();
		};

		const wv2HostW = createStompWebView2Host({
			getHostContainer: (hwnd) => {
				if (!stageEl.isConnected) return null;
				const direct =
					stageEl.querySelector<HTMLElement>(`[data-hwnd="${hwnd}"] > .w32-client`) ??
					stageEl.querySelector<HTMLElement>(`[data-hwnd="${hwnd}"]`);
				if (direct) return direct;
				const findParentHwnd = (nodes: typeof latestTree.windows): number => {
					for (const n of nodes) {
						if (n.hwnd === hwnd) return n.parentHwnd;
						if (Array.isArray(n.children) && n.children.length > 0) {
							const found = findParentHwnd(n.children as typeof latestTree.windows);
							if (found) return found;
						}
					}
					return 0;
				};
				const parentHwnd = findParentHwnd(latestTree.windows);
				if (parentHwnd) {
					return (
						stageEl.querySelector<HTMLElement>(`[data-hwnd="${parentHwnd}"] > .w32-client`) ??
						stageEl.querySelector<HTMLElement>(`[data-hwnd="${parentHwnd}"]`) ??
						stageEl
					);
				}
				return stageEl;
			},
			stompProxyUrl: (url) => rewriteWebView2UrlW(url),
			onNavigationStarting: (controllerId, uri) => {
				const iframeUrl = rewriteWebView2UrlW(uri);
				diag.webView2Navigations.push({ controllerId, guestUrl: uri, iframeUrl });
				if (diag.webView2Navigations.length > 50) diag.webView2Navigations.shift();
				if (/^roblox-studio-auth(?:-in)?:/i.test(uri)) {
					void callWorkerRpc('deliverAuthCallback', uri, controllerId);
					return true;
				}
				if (STUDIO_OAUTH_RE.test(iframeUrl)) {
					runOAuthAuthorizeW(iframeUrl, 'WebView2', controllerId);
					return true;
				}
				return false;
			},
			onLaunchingExternalUriScheme: (_controllerId, uri) => {
				if (/^roblox-studio-auth(?:-in)?:/i.test(uri)) {
					void callWorkerRpc('deliverAuthCallback', uri);
					return true;
				}
				return false;
			},
		});
		wv2HostW.setCallbacks({
			onNavigationStarting: (id, uri, isRedirect, isUser) => {
				worker.postMessage({ type: 'webview2-event', args: ['navigationStarting', id, uri, isRedirect, isUser] });
			},
			onNavigationCompleted: (id, ok, status, uri) => {
				worker.postMessage({ type: 'webview2-event', args: ['navigationCompleted', id, ok, status, uri] });
			},
			onSourceChanged: (id, uri) => {
				worker.postMessage({ type: 'webview2-event', args: ['sourceChanged', id, uri] });
			},
			onTitleChanged: (id, title) => {
				worker.postMessage({ type: 'webview2-event', args: ['titleChanged', id, title] });
			},
			onWebMessageReceived: (id, message, isJson) => {
				worker.postMessage({ type: 'webview2-event', args: ['webMessage', id, message, isJson] });
			},
			onLaunchingExternalUriScheme: (id, uri) => {
				worker.postMessage({ type: 'webview2-event', args: ['externalUri', id, uri] });
			},
		});

		const prevOnHostMsg = renderer.onHostMessage;
		renderer.onHostMessage = (msg) => {
			if (msg.type === 'mouse-event') {
				worker.postMessage({
					type: msg.kind === 'wheel' ? 'wheel' : 'mouse',
					hwnd: msg.hwnd,
					kind: msg.kind,
					x: msg.x,
					y: msg.y,
					buttons: msg.buttons,
					wheelDelta: msg.wheelDelta,
				});
			} else if (msg.type === 'key-event') {
				worker.postMessage({
					type: 'key',
					hwnd: msg.hwnd,
					kind: msg.kind,
					keyCode: msg.keyCode,
					lParam: msg.lParam ?? 0,
				});
			} else if (msg.type === 'command') {
				worker.postMessage({
					type: 'command',
					hwnd: msg.hwnd,
					id: msg.id,
					notifyCode: msg.notifyCode ?? 0,
					controlHwnd: msg.controlHwnd ?? 0,
				});
			} else if (msg.type === 'close-window') {
				worker.postMessage({ type: 'close', hwnd: msg.hwnd });
			} else if (msg.type === 'tab-select') {
				worker.postMessage({ type: 'tab-select', hwnd: msg.hwnd, index: msg.index });
			} else if (msg.type === 'resize-window') {
				worker.postMessage({ type: 'resize', hwnd: msg.hwnd, width: msg.width, height: msg.height });
			} else if (msg.type === 'timer') {
				worker.postMessage({ type: 'timer', hwnd: msg.hwnd, timerId: msg.timerId ?? 1, nowMs: msg.nowMs ?? Date.now() });
			} else if ((msg as { type: string }).type === 'menu-open') {
				const m = msg as unknown as { hwnd: number; hmenu: number; subMenu: number; index: number };
				worker.postMessage({ type: 'menu-open', hwnd: m.hwnd, hmenu: m.hmenu, subMenu: m.subMenu, index: m.index });
			}
			prevOnHostMsg?.(msg);
		};

		let activeClientOverlayW: { el: HTMLDivElement; stop: () => Promise<void> } | null = null;
		const closeClientOverlayW = (): void => {
			if (!activeClientOverlayW) return;
			const cur = activeClientOverlayW;
			activeClientOverlayW = null;
			cur.el.remove();
			void cur.stop();
		};
		const mountClientOverlayW = (res: RobloxClientHandoffResult): void => {
			closeClientOverlayW();
			if (!res.ok || !res.playFrameUrl) return;
			const wrap = document.createElement('div');
			wrap.className = 'roblox-studio-client-overlay';
			wrap.style.cssText =
				'position:fixed;inset:24px;z-index:9999;display:flex;flex-direction:column;background:#0a0c10;border:1px solid #335fff;border-radius:8px;overflow:hidden;box-shadow:0 16px 48px rgba(0,0,0,0.65);';
			const bar = document.createElement('div');
			bar.style.cssText =
				'display:flex;align-items:center;justify-content:space-between;padding:6px 12px;background:#14161b;color:#f7f7f8;font:600 13px/1.2 sans-serif;';
			const titleEl = document.createElement('span');
			titleEl.textContent = res.room?.title || 'Roblox Client (WebClient.wasm)';
			const closeBtn = document.createElement('button');
			closeBtn.type = 'button';
			closeBtn.textContent = 'Stop Test';
			closeBtn.style.cssText =
				'padding:4px 10px;border:0;border-radius:4px;background:#e53935;color:#fff;font:600 12px sans-serif;cursor:pointer;';
			closeBtn.addEventListener('click', closeClientOverlayW);
			bar.append(titleEl, closeBtn);
			const iframe = document.createElement('iframe');
			iframe.src = res.playFrameUrl;
			iframe.style.cssText = 'flex:1;width:100%;border:0;background:#000;';
			iframe.setAttribute('allow', 'cross-origin-isolated; fullscreen; pointer-lock');
			wrap.append(bar, iframe);
			document.body.appendChild(wrap);
			activeClientOverlayW = { el: wrap, stop: res.stop };
		};

		const RIBBON_TAB_COORDS_W: Record<string, { x: number; y: number }> = {
			home: { x: 255, y: 13 },
			model: { x: 318, y: 13 },
			test: { x: 378, y: 13 },
			view: { x: 436, y: 13 },
			plugins: { x: 506, y: 13 },
			avatar: { x: 506, y: 13 },
			ui: { x: 318, y: 13 },
		};
		const VIEW_PANEL_COORDS_W: Record<string, { x: number; y: number }> = {
			explorer: { x: 36, y: 62 },
			properties: { x: 96, y: 62 },
			toolbox: { x: 176, y: 64 },
			output: { x: 276, y: 42 },
			scripts: { x: 276, y: 64 },
			debugger: { x: 380, y: 42 },
		};
		const sendMouseW = (hwnd: number, kind: string, x: number, y: number, buttons: number): void => {
			worker.postMessage({ type: 'mouse', hwnd, kind, x, y, buttons });
		};
		const applyInitialActionW = (): void => {
			if (diag.initialActionApplied || diag.stage !== 'running') return;
			const viewKey = launchConfig.initialView?.toLowerCase() ?? '';
			const panelKey = launchConfig.initialPanel?.toLowerCase() ?? '';
			if (!viewKey && !panelKey) return;
			const mainWin =
				latestTree.windows.find((w) => w.parentHwnd === 0 && w.visible && /roblox studio/i.test(w.text || '')) ??
				latestTree.windows.find((w) => w.parentHwnd === 0 && w.visible);
			if (!mainWin) return;
			const hwnd = mainWin.hwnd;
			const clickMain = (x: number, y: number, delayMs = 0): void => {
				const run = () => {
					sendMouseW(hwnd, 'move', x, y, 0);
					sendMouseW(hwnd, 'ldown', x, y, 1);
					window.setTimeout(() => sendMouseW(hwnd, 'lup', x, y, 0), 60);
				};
				if (delayMs > 0) window.setTimeout(run, delayMs);
				else run();
			};
			if (panelKey === 'play') {
				diag.initialActionApplied = true;
				diag.initialActionTarget = 'panel:play';
				window.setTimeout(() => {
					worker.postMessage({ type: 'key', hwnd, kind: 'down', keyCode: 0x74, lParam: 0 });
					window.setTimeout(() => {
						worker.postMessage({ type: 'key', hwnd, kind: 'up', keyCode: 0x74, lParam: 0 });
					}, 60);
				}, 400);
				return;
			}
			if (panelKey) {
				const viewTab = RIBBON_TAB_COORDS_W.view;
				const panelBtn = VIEW_PANEL_COORDS_W[panelKey];
				diag.initialActionApplied = true;
				diag.initialActionTarget = `panel:${panelKey}`;
				clickMain(viewTab.x, viewTab.y, 400);
				if (panelBtn) clickMain(panelBtn.x, panelBtn.y, 1100);
				return;
			}
			const tabCoord = RIBBON_TAB_COORDS_W[viewKey];
			if (tabCoord) {
				diag.initialActionApplied = true;
				diag.initialActionTarget = `view:${viewKey}`;
				clickMain(tabCoord.x, tabCoord.y, 400);
			}
		};

		const vibeApi = {
			workerActive: true,
			diag,
			get webgl2() {
				return diag.webgl2Stats ?? null;
			},
			get egl() {
				return diag.eglStats ?? null;
			},
			getWindowTree: () => callWorkerRpc('getWindowTree'),
			getBakeState: () => callWorkerRpc('getBakeState'),
			getEglStats: () => callWorkerRpc('getEglStats'),
			getWebGL2Stats: () => callWorkerRpc('getWebGL2Stats'),
			getWasmStats: () => callWorkerRpc('getWasmStats'),
			exportHleSnapshot: () => callWorkerRpc<Uint8Array>('exportHleSnapshot'),
			triggerStartPageResume: (force = false) => callWorkerRpc<StartPageResumeState>('triggerStartPageResume', force),
			refreshTemplateModel: (force = true) => callWorkerRpc('refreshTemplateModel', force),
			getGuestInputState: () => callWorkerRpc('getGuestInputState'),
			mountStudioPlugins: () => callWorkerRpc<number>('mountStudioPlugins'),
		};
		(window as unknown as Record<string, unknown>).__VIBESTUDIO__ = vibeApi;
		diag.triggerStartPageResume = vibeApi.triggerStartPageResume;
		diag.refreshTemplateModel = async (force = true) => {
			await vibeApi.refreshTemplateModel(force);
		};
		diag.getWindowTree = () => latestTree as unknown as ReturnType<X86HleKernel['getWindowTreeSnapshot']>;
		(diag as unknown as Record<string, unknown>).getBakeState = vibeApi.getBakeState;
		(diag as unknown as Record<string, unknown>).getEglStats = vibeApi.getEglStats;
		(diag as unknown as Record<string, unknown>).getWebGL2Stats = vibeApi.getWebGL2Stats;
		(diag as unknown as Record<string, unknown>).getWasmStats = vibeApi.getWasmStats;
		(diag as unknown as Record<string, unknown>).exportHleSnapshot = vibeApi.exportHleSnapshot;
		(diag as unknown as Record<string, unknown>).getGuestInputState = vibeApi.getGuestInputState;
		(diag as unknown as Record<string, unknown>).mountStudioPlugins = vibeApi.mountStudioPlugins;

		let resizeRafId: number | null = null;
		let resizeTimer: number | null = null;
		let resizeFlushQueued = false;
		let lastPostedResizeW = 0;
		let lastPostedResizeH = 0;
		const postStageSize = (): boolean => {
			const rect = stageEl.getBoundingClientRect();
			const w = Math.max(0, Math.round(rect.width));
			const h = Math.max(0, Math.round(rect.height));
			if (w <= 0 || h <= 0) return false;
			if (w === lastPostedResizeW && h === lastPostedResizeH) return false;
			lastPostedResizeW = w;
			lastPostedResizeH = h;
			worker.postMessage({ type: 'resize', width: w, height: h });
			diag.lastResize = {
				stageWidth: w,
				stageHeight: h,
				clientWidth: w,
				clientHeight: h,
				hwnd: 0,
				applied: true,
			} as unknown as EmbeddedStageResizeResult;
			return true;
		};
		const scheduleStageResize = (): void => {
			// Leading-edge dispatch: post the first resize immediately (0ms),
			// coalesce subsequent drag frames per rAF, and flush the final size.
			if (resizeRafId === null && resizeTimer === null) {
				postStageSize();
				if (typeof requestAnimationFrame === 'function') {
					resizeRafId = requestAnimationFrame(() => {
						resizeRafId = null;
						if (resizeFlushQueued) {
							resizeFlushQueued = false;
							if (postStageSize()) {
								scheduleStageResize();
							}
						}
					});
				} else {
					resizeTimer = window.setTimeout(() => {
						resizeTimer = null;
						if (resizeFlushQueued) {
							resizeFlushQueued = false;
							postStageSize();
						}
					}, 16);
				}
				return;
			}
			resizeFlushQueued = true;
		};
		const ro = typeof ResizeObserver !== 'undefined'
			? new ResizeObserver(scheduleStageResize)
			: null;
		ro?.observe(stageEl);

		worker.addEventListener('message', (ev: MessageEvent<unknown>) => {
			const msg = ev.data as Record<string, unknown> | null;
			if (!msg || typeof msg.type !== 'string') return;
			switch (msg.type) {
				case 'status':
					setStatus(Number(msg.pct ?? 0), String(msg.msg ?? ''), msg.meta as string | undefined);
					break;
				case 'loader':
					if (msg.action === 'dismiss') dismissLoader(Boolean(msg.force));
					break;
				case 'title':
					if (typeof msg.title === 'string' && msg.title) document.title = msg.title;
					break;
				case 'cursor':
					if (typeof msg.cursor === 'string') {
						const el = stageEl.querySelector<HTMLElement>('.w32-desktop');
						if (el) el.style.cursor = msg.cursor;
					}
					break;
				case 'window-tree': {
					const tree = msg.tree as typeof latestTree;
					syncTreeStatsLocal(tree);
					renderer.renderWindowTree(tree as unknown as Parameters<Win32HtmlRenderer['renderWindowTree']>[0]);
					wv2HostW.syncContainers?.();
					break;
				}
				case 'framebuffer': {
					diag.framebufferUpdates += 1;
					const hwnd = Number(msg.hwnd);
					const width = Number(msg.width);
					const height = Number(msg.height);
					const source = msg.source === 'present' || msg.source === 'gdi' ? msg.source : undefined;
					diag.lastFramebuffer = { hwnd, width, height };
					renderer.updateFramebuffer(hwnd, width, height, msg.rgba as Uint8ClampedArray, source);
					break;
				}
				case 'guest-log': {
					const line = String(msg.line ?? '');
					if (line) {
						diag.guestLogs.push(line);
						if (diag.guestLogs.length > 2000) diag.guestLogs.shift();
						if (msg.isPlugin) {
							diag.pluginLogs.push(line);
							if (diag.pluginLogs.length > 200) diag.pluginLogs.shift();
						}
					}
					break;
				}
				case 'diag':
					if (msg.diag && typeof msg.diag === 'object') {
						Object.assign(diag, msg.diag);
					}
					break;
				case 'ready': {
					if (msg.diag && typeof msg.diag === 'object') Object.assign(diag, msg.diag);
					const usedPrebaked = Boolean(msg.usedPrebakedPlaceSnapshot);
					const autoLogin = Boolean(msg.autoLogin);
					const restoredHasLoginModal = Boolean(msg.restoredHasLoginModal);
					renderer.focusPrimaryWindow();
					postStageSize();
					const autoOpenBaseplateForAction =
						!directPlaceLaunch &&
						!usedPrebaked &&
						Boolean(launchConfig.initialView || launchConfig.initialPanel);
					if ((directPlaceLaunch || autoOpenBaseplateForAction) && !usedPrebaked) {
						const baselineWindows = diag.windowCount;
						let ideReadyFbBaseline: number | null = null;
						let revealed = false;
						const reveal = (reason: string): void => {
							if (revealed) return;
							revealed = true;
							diag.directPlaceState = 'ready';
							dismissLoader(true);
							if (reason !== 'missing-qml-window') applyInitialActionW();
						};
						const fallbackTimer = window.setTimeout(() => reveal('timeout'), 180_000);
						const pollReady = (): void => {
							if (revealed || diag.stage !== 'running') {
								window.clearTimeout(fallbackTimer);
								return;
							}
							const ideLogReady = diag.guestLogs.some((line) =>
								/RobloxIDEDoc::activate|openPlaceSessionConfigWithStream\s*-\s*end|RobloxMainWindow::showTabWidgets/i.test(line),
							);
							const hasPlaceTitle = diag.windowTitles.some((t) => /\bPlace\d+\b/i.test(t));
							const newIdeWindow = diag.windowCount >= Math.max(10, baselineWindows + 1) && (ideLogReady || hasPlaceTitle);
							if (ideLogReady && ideReadyFbBaseline === null) ideReadyFbBaseline = diag.framebufferUpdates;
							if (newIdeWindow || (ideReadyFbBaseline !== null && diag.framebufferUpdates >= ideReadyFbBaseline + 2)) {
								window.clearTimeout(fallbackTimer);
								reveal(newIdeWindow ? 'ide-window' : 'ide-log-painted');
								return;
							}
							window.setTimeout(pollReady, 250);
						};
						window.setTimeout(() => {
							const qmlWin = latestTree.windows.find((w) => w.hwnd === 0x10078 && w.visible);
							if (!qmlWin) {
								reveal('missing-qml-window');
								return;
							}
							const idx = launchConfig.templateIndex !== null && launchConfig.templateIndex >= 0
								? launchConfig.templateIndex
								: 0;
							const col = idx % 7;
							const row = Math.floor(idx / 7);
							const cardX = 205 + col * 172;
							const cardY = 220 + row * 226;
							sendMouseW(0x10078, 'move', cardX, cardY, 0);
							sendMouseW(0x10078, 'ldown', cardX, cardY, 1);
							window.setTimeout(() => {
								sendMouseW(0x10078, 'lup', cardX, cardY, 0);
								pollReady();
							}, 80);
						}, 1500);
					} else if (launchConfig.initialView || launchConfig.initialPanel) {
						window.setTimeout(() => applyInitialActionW(), 600);
					}
					if (autoLogin && restoredHasLoginModal) {
						window.setTimeout(() => {
							const loginWin = findStudioLoginModalWindow(
								latestTree.windows as unknown as Parameters<typeof findStudioLoginModalWindow>[0],
							);
							if (!loginWin) {
								dismissLoader();
								return;
							}
							diag.autoLoginTriggered = true;
							sendMouseW(loginWin.hwnd, 'move', 183, 121, 0);
							sendMouseW(loginWin.hwnd, 'ldown', 183, 121, 1);
							window.setTimeout(() => sendMouseW(loginWin.hwnd, 'lup', 183, 121, 0), 80);
							window.setTimeout(() => dismissLoader(), 25_000);
						}, 900);
					}
					break;
				}
				case 'test-mode-launch': {
					const event = msg.event as RobloxStudioTestModeLaunchEvent;
					void handoffStudioPlaceToWebClient(event, {
						fetchImpl: (input, init) => fetch(input, init),
						baseUrlOverride: window.location.origin,
						fallbackPlace: 'baseplate',
					}).then((res) => {
						diag.lastTestModeHandoff = {
							ok: res.ok,
							stage: res.stage,
							instanceId: event.instanceId,
							task: event.task,
							localPlaceFile: event.localPlaceFile,
							roomId: res.room?.id,
							place: res.room?.place,
							instanceCount: res.join?.instanceCount,
							playFrameUrl: res.playFrameUrl,
							usedFallbackPlace: res.usedFallbackPlace,
							error: res.error,
						};
						if (res.ok && res.playFrameUrl) mountClientOverlayW(res);
					}).catch((err: unknown) => {
						const message = err instanceof Error ? err.message : String(err);
						diag.lastTestModeHandoff = {
							ok: false,
							stage: 'error',
							instanceId: event.instanceId,
							task: event.task,
							localPlaceFile: event.localPlaceFile,
							error: message,
						};
						console.warn('[vibestudio] Test Mode -> WebClient.wasm handoff rejected:', message);
					});
					break;
				}
				case 'webview2': {
					const op = String(msg.op ?? '');
					const controllerId = Number(msg.controllerId ?? 0);
					if (op === 'createSurface') {
						wv2HostW.createSurface(controllerId, Number(msg.hwnd ?? 0), msg.bounds as never, Boolean(msg.visible));
					} else if (op === 'updateBounds') {
						wv2HostW.updateBounds(controllerId, msg.bounds as never, Number(msg.zoomFactor ?? 1));
					} else if (op === 'setVisible') {
						wv2HostW.setVisible(controllerId, Boolean(msg.visible));
					} else if (op === 'setBackgroundColor') {
						wv2HostW.setBackgroundColor(controllerId, msg.color as never);
					} else if (op === 'navigate') {
						const vhostMap = new Map<string, never>(
							Array.isArray(msg.virtualHosts) ? (msg.virtualHosts as Array<[string, never]>) : [],
						);
						wv2HostW.navigate(controllerId, String(msg.url ?? ''), vhostMap);
					} else if (op === 'navigateToString') {
						wv2HostW.navigateToString(controllerId, String(msg.html ?? ''));
					} else if (op === 'reload') {
						wv2HostW.reload(controllerId);
					} else if (op === 'stop') {
						wv2HostW.stop(controllerId);
					} else if (op === 'goBack') {
						wv2HostW.goBack(controllerId);
					} else if (op === 'goForward') {
						wv2HostW.goForward(controllerId);
					} else if (op === 'executeScript') {
						const script = String(msg.script ?? '');
						if (typeof msg.requestId === 'number') {
							void Promise.resolve(wv2HostW.executeScriptAsync?.(controllerId, script) ?? 'null').then((resultJson) => {
								worker.postMessage({ type: 'webview2-exec-result', requestId: msg.requestId, resultJson });
							});
						} else {
							wv2HostW.executeScript(controllerId, script);
						}
					} else if (op === 'addDocumentCreatedScript') {
						wv2HostW.addDocumentCreatedScript(controllerId, String(msg.scriptId ?? ''), String(msg.script ?? ''));
					} else if (op === 'removeDocumentCreatedScript') {
						wv2HostW.removeDocumentCreatedScript(controllerId, String(msg.scriptId ?? ''));
					} else if (op === 'postWebMessage') {
						wv2HostW.postWebMessage(controllerId, String(msg.message ?? ''), Boolean(msg.isJson));
					} else if (op === 'setVirtualHostMapping') {
						wv2HostW.setVirtualHostMapping(controllerId, String(msg.hostName ?? ''), String(msg.folderPath ?? ''), Number(msg.accessKind ?? 0));
					} else if (op === 'clearVirtualHostMapping') {
						wv2HostW.clearVirtualHostMapping(controllerId, String(msg.hostName ?? ''));
					} else if (op === 'close') {
						wv2HostW.close(controllerId);
					}
					break;
				}
				case 'host-rpc': {
					const id = Number(msg.id);
					const method = String(msg.method ?? '');
					void (async () => {
						try {
							if (method === 'fileDialog') {
								const picked = await pickBrowserFileW(msg.payload as never);
								if (picked?.bytes) {
									worker.postMessage({ type: 'host-rpc-result', id, ok: true, result: picked }, [picked.bytes]);
								} else {
									worker.postMessage({ type: 'host-rpc-result', id, ok: true, result: picked });
								}
							} else if (method === 'browseFolder') {
								if (!hasUserActW('folder')) {
									worker.postMessage({ type: 'host-rpc-result', id, ok: true, result: null });
									return;
								}
								const winWithDir = window as Window & { showDirectoryPicker?: () => Promise<{ name: string }> };
								if (typeof winWithDir.showDirectoryPicker !== 'function') {
									worker.postMessage({ type: 'host-rpc-result', id, ok: true, result: null });
									return;
								}
								try {
									const handle = await winWithDir.showDirectoryPicker();
									const safeDir = (handle?.name || 'Documents').replace(/[^A-Za-z0-9._ -]/g, '_');
									worker.postMessage({ type: 'host-rpc-result', id, ok: true, result: `C:\\Users\\user\\Documents\\${safeDir}` });
								} catch {
									worker.postMessage({ type: 'host-rpc-result', id, ok: true, result: null });
								}
							} else if (method === 'shellExecute') {
								const req = msg.payload as { verb: string; file: string; parameters: string };
								diag.lastShellExecute = req;
								const targetUrl = String(req.file || '').trim().replace(/^"(.*)"$/, '$1').trim();
								if (STUDIO_OAUTH_RE.test(targetUrl)) runOAuthAuthorizeW(targetUrl, 'ShellExecute');
								worker.postMessage({ type: 'host-rpc-result', id, ok: true, result: true });
							} else {
								worker.postMessage({ type: 'host-rpc-result', id, ok: false, error: `Unknown host-rpc: ${method}` });
							}
						} catch (err) {
							worker.postMessage({
								type: 'host-rpc-result',
								id,
								ok: false,
								error: err instanceof Error ? err.message : String(err),
							});
						}
					})();
					break;
				}
				case 'rpc-result': {
					const pending = pendingRpcs.get(Number(msg.id));
					if (pending) {
						pendingRpcs.delete(Number(msg.id));
						if (msg.ok) pending.resolve(msg.result);
						else pending.reject(new Error(String(msg.error ?? 'Worker RPC failed')));
					}
					break;
				}
			}
		});
		worker.addEventListener('error', (ev) => {
			diag.stage = 'error';
			diag.error = ev.message || 'Worker script error';
			console.error('[vibestudio] worker error:', ev);
			setStatus(100, `Studio worker failed: ${diag.error}`);
		});
		window.addEventListener('beforeunload', () => {
			ro?.disconnect();
			if (resizeTimer !== null) window.clearTimeout(resizeTimer);
			closeClientOverlayW();
			worker.postMessage({ type: 'close', hwnd: 0 });
			worker.terminate();
		});

		const qsgRenderLoopParamW = searchParams.get('qsg_render_loop');
		const qsgRenderLoopW =
			(qsgRenderLoopParamW && qsgRenderLoopParamW.trim()) ||
			String((globalThis as { __VIBE_QSG_RENDER_LOOP?: unknown }).__VIBE_QSG_RENDER_LOOP || '').trim() ||
			'threaded';
		const stageRect = stageEl.getBoundingClientRect();
		worker.postMessage({
			type: 'init',
			payload: {
				origin: window.location.origin,
				pathname: window.location.pathname,
				search: window.location.search,
				theme: String((globalThis as { __vibeStudioTheme?: unknown }).__vibeStudioTheme ?? ''),
				qsgRenderLoop: qsgRenderLoopW,
				useWasmHleEngine,
				disableAot: searchParams.get('aot') === '0',
				directPlaceLaunch,
				directOpeningLabel,
				hasPrebakedPlaceSnapshot: Boolean(rawLaunch?.hasPrebakedSnapshot) || searchParams.get('placeSnapshot') === '1',
				placeId: launchConfig.placeId,
				stageWidth: Math.max(0, Math.round(stageRect.width)),
				stageHeight: Math.max(0, Math.round(stageRect.height)),
			},
		});
		return;
	}

	try {
		diag.stage = 'loading_snapshot';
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
		// Overlap account probe with NtKernel init, WASM module compilation, and bundle manifest fetch.
		const ntInitPromise = ntKernel.init();
		const osWasmPromise = ensureOsWasmModulesInitialized().catch(() => null);
		const surfaceWasmPromise = initSurfaceWasmFromUrl('/vibedos-wasm/vibe-surface.wasm').catch(() => null);
		const vibeHlePromise = useWasmHleEngine ? loadVibeHleWasm(VIBE_HLE_WASM_URL) : Promise.resolve(null);
		const bundleManifestPromise = bundleResolver.getManifest(STUDIO_BUNDLE_BASE_URL).catch((err) => {
			console.warn('[vibestudio] failed to load Roblox Studio bundle manifest:', err);
			return null;
		});
		const authenticatedUser = await probeAuthenticatedStudioUser(
			(url, init) => fetch(url, init),
			window.location.origin,
		);
		const snapshotPlan = resolveStudioSnapshotPlan({
			snapshotParam: searchParams.get('snapshot'),
			user: authenticatedUser,
		});
		diag.authMode = snapshotPlan.authMode;
		diag.authenticatedUser = snapshotPlan.user;
		diag.snapshotUrl = snapshotPlan.manifestUrl;

		const fetchSnapshotWithFallback = async (): Promise<HleSnapshot> => {
			const hasPrebakedPlaceSnapshot =
				Boolean(rawLaunch?.hasPrebakedSnapshot) ||
				searchParams.get('placeSnapshot') === '1';
			if (
				directPlaceLaunch &&
				hasPrebakedPlaceSnapshot &&
				launchConfig.placeId &&
				/^\d+$/.test(launchConfig.placeId)
			) {
				const placeManifestUrl = `${STUDIO_BUNDLE_URL_PREFIX}place-snapshots/${launchConfig.placeId}/studio-place-${launchConfig.placeId}.manifest.json`;
				try {
					diag.snapshotUrl = placeManifestUrl;
					diag.directPlaceState = 'loading-prebaked';
					const snap = await fetchAndDecodeMenuSnapshot(placeManifestUrl, diag, setStatus);
					usedPrebakedPlaceSnapshot = true;
					return snap;
				} catch (placeErr) {
					console.info(
						'[vibestudio] pre-baked place snapshot %s unavailable (%s), falling back to %s',
						placeManifestUrl,
						placeErr instanceof Error ? placeErr.message : String(placeErr),
						snapshotPlan.manifestUrl,
					);
					diag.chunksDone = 0;
					diag.chunksTotal = 0;
					diag.loadedBytes = 0;
					diag.totalBytes = 0;
					diag.rawBytes = 0;
					diag.cacheHits = 0;
					diag.snapshotUrl = snapshotPlan.manifestUrl;
				}
			}
			if (directPlaceLaunch) {
				diag.directPlaceState = 'opening-from-startpage';
			}
			try {
				return await fetchAndDecodeMenuSnapshot(snapshotPlan.manifestUrl, diag, setStatus);
			} catch (primaryErr) {
				if (!snapshotPlan.fallbackManifestUrl) throw primaryErr;
				console.warn(
					'[vibestudio] primary snapshot %s unavailable (%s), falling back to %s',
					snapshotPlan.manifestUrl,
					primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
					snapshotPlan.fallbackManifestUrl,
				);
				diag.chunksDone = 0;
				diag.chunksTotal = 0;
				diag.loadedBytes = 0;
				diag.totalBytes = 0;
				diag.rawBytes = 0;
				diag.cacheHits = 0;
				diag.snapshotUrl = snapshotPlan.fallbackManifestUrl;
				diag.authMode = 'menu-manual';
				return await fetchAndDecodeMenuSnapshot(snapshotPlan.fallbackManifestUrl, diag, setStatus);
			}
		};

		const [_, osWasmResult, surfaceWasmResult, vibeHleExports, decodedSnapshot, bundleManifest] =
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
			// Exclude BuiltInPlugins/ and BuiltInStandalonePlugins/ (114 .rbxm files, 41.8 MB) during
			// menu/Start Page boot so PluginLoaderCache does not hash 41.8 MB via Qt5Core qHash before
			// RobloxMainWindow (0x10024) and libEGL are reached; mount on demand via mountStudioPlugins().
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
			(diag as Record<string, unknown>).mountStudioPlugins = (): number => {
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
			// Pre-warm CA bundle so TLS verification during OAuth token exchange has zero fetch stall.
			void bundleResolver.resolveUrl(`${STUDIO_BUNDLE_URL_PREFIX}ssl/cacert.pem`).catch(() => {});
		}

		// Sync host theme (window.__vibeStudioTheme set by studio.astro: 'dark' | 'light', default 'light')
		// into both Roblox Studio GlobalSettings_13.xml (UI Theme) and HKCU AppsUseLightTheme DWORD.
		{
			const rawTheme = String(
				(globalThis as { __vibeStudioTheme?: unknown }).__vibeStudioTheme ?? '',
			).toLowerCase();
			const isDark = rawTheme === 'dark';
			const uiTheme = isDark ? 'Dark' : 'Light';
			const appsUseLightTheme = isDark ? 0 : 1;
			ntKernel.registry.setValue(
				'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
				'AppsUseLightTheme',
				{ type: 4 /* REG_DWORD */, data: appsUseLightTheme },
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
			const appDataGlobalSettingsPosix = ntKernel.objectManager.windowsToPosix(
				'C:\\Users\\user\\AppData\\Local\\Roblox\\GlobalSettings_13.xml',
			);
			const studioGlobalSettingsPosix = ntKernel.objectManager.windowsToPosix(
				'C:\\RobloxStudio\\GlobalSettings_13.xml',
			);
			await memFs.writeFile(appDataGlobalSettingsPosix, globalSettingsXml);
			await memFs.writeFile(studioGlobalSettingsPosix, globalSettingsXml);
		}

		if (osWasmResult) {
			const values = Object.values(osWasmResult);
			diag.osWasmTotal = values.length;
			diag.osWasmLoaded = values.filter(Boolean).length;
		}

		setStatus(92, 'Restoring RobloxStudioBeta.exe (PE32) snapshot...');
		diag.stage = 'restoring';
		const tRestore0 = performance.now();

		const renderer = new Win32HtmlRenderer(stageEl, {
			theme: 'win10',
			osProfile: 'win10',
			embedded: true,
			autoInjectStyles: true,
			enableAudio: false,
			onTitleChange: (title) => {
				if (title) document.title = title;
			},
		});

		const syncTreeStats = (tree: { windows: Array<{ visible: boolean; title?: string; text?: string }> }): void => {
			diag.windowCount = tree.windows.length;
			diag.visibleWindowCount = tree.windows.filter((w) => w.visible).length;
			diag.windowTitles = tree.windows
				.map((w) => w.text || w.title || '')
				.filter((t) => t.length > 0);
		};

		const rewriteStudioWebView2Url = (rawUrl: string): string => {
			try {
				const parsed = new URL(rawUrl);
				if (/^(?:[a-z0-9-]+\.)?roblox\.com$/i.test(parsed.hostname)) {
					return `${window.location.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
				}
			} catch {
				// Keep non-URL schemes intact
			}
			return rawUrl;
		};

		const STUDIO_OAUTH_AUTHORIZE_RE =
			/^https?:\/\/(?:[a-z0-9-]+\.)?roblox\.in\.net\/oauth\/v1\/authorize(?:\?|$|#)/i;

		let kernelRef: X86HleKernel | null = null;

		const runStudioOAuthAuthorize = (
			targetUrl: string,
			kernel: X86HleKernel,
			source: 'ShellExecute' | 'WebView2',
			controllerId?: number,
		): void => {
			void (async () => {
				try {
					const parsed = new URL(targetUrl);
					const authzUrl = `${parsed.origin}/oauth/v1/authorizations`;
					const res = await fetch(authzUrl, {
						method: 'POST',
						headers: { 'Content-Type': 'text/plain' },
						body: JSON.stringify(Object.fromEntries(parsed.searchParams)),
						credentials: 'include',
						redirect: 'manual',
					});
					let loc = res.headers.get('location')?.trim() ?? '';
					if (!loc && res.ok) {
						const body = await res.json().catch(() => null);
						if (typeof body?.location === 'string') loc = body.location.trim();
					}
					const callbackPrefix = loc ? loc.split('?')[0] : '';
					if (!loc) {
						diag.lastOAuthDelivery = {
							delivered: false,
							status: res.status,
							reason: 'missing-oauth-location',
						};
						console.warn(
							'[vibestudio] OAuth authorize POST returned no location (source=%s status=%d)',
							source,
							res.status,
						);
						return;
					}
					// In Path A ("Login via Studio"), EmbeddedWebBrowserWindows2 listens on
					// ICoreWebView2::NavigationStarting for the roblox-studio-auth(-in):/ redirect.
					if (source === 'WebView2' && controllerId !== undefined) {
						const wv = kernel.win32.webview2.getWebViewByControllerId(controllerId);
						if (wv) {
							kernel.win32.webview2.dispatchNavigationStarting(wv.addr, kernel.mem, loc, false, true);
							console.info(
								'[vibestudio] WebView2 NavigationStarting dispatched (ctrl=%d callback=%s)',
								controllerId,
								callbackPrefix,
							);
						}
					}
					const delivery = deliverRobloxStudioAuthCallback(kernel, loc);
					diag.lastOAuthDelivery = {
						...delivery,
						status: res.status,
						callbackPrefix,
					};
					if (delivery.delivered) {
						console.info(
							'[vibestudio] OAuth pipe delivery ok (via=%s status=%d callback=%s pipe=%s buildId=%s source=%s bytes=%d)',
							source,
							res.status,
							callbackPrefix,
							delivery.pipeName,
							delivery.buildIdentifier,
							delivery.buildIdentifierSource,
							delivery.bytesWritten,
						);
					} else {
						console.warn('[vibestudio] OAuth pipe delivery failed (via=%s):', source, diag.lastOAuthDelivery);
					}
				} catch (err) {
					const msg = err instanceof Error ? err.message : String(err);
					diag.lastOAuthDelivery = { delivered: false, reason: msg };
					console.error('[vibestudio] OAuth authorize flow error (via=%s):', source, err);
				}
			})();
		};

		const wv2Host = createStompWebView2Host({
			getHostContainer: (hwnd) => {
				if (!stageEl.isConnected) return null;
				const direct =
					stageEl.querySelector<HTMLElement>(`[data-hwnd="${hwnd}"] > .w32-client`) ??
					stageEl.querySelector<HTMLElement>(`[data-hwnd="${hwnd}"]`);
				if (direct) return direct;
				// Child QWidget (e.g. EmbeddedWebBrowserWindows2 0x10080) mounts inside its parent QDialog (0x1007c).
				const tree = kernelRef?.getWindowTreeSnapshot();
				const findParentHwnd = (
					nodes: Array<{ hwnd: number; parentHwnd: number; children?: Array<{ hwnd: number; parentHwnd: number; children?: unknown[] }> }>,
				): number => {
					for (const n of nodes) {
						if (n.hwnd === hwnd) return n.parentHwnd;
						if (n.children && n.children.length > 0) {
							const found = findParentHwnd(n.children as typeof nodes);
							if (found) return found;
						}
					}
					return 0;
				};
				if (tree) {
					const parentHwnd = findParentHwnd(tree.windows as Array<{ hwnd: number; parentHwnd: number; children?: Array<{ hwnd: number; parentHwnd: number; children?: unknown[] }> }>);
					if (parentHwnd) {
						const parentEl =
							stageEl.querySelector<HTMLElement>(`[data-hwnd="${parentHwnd}"] > .w32-client`) ??
							stageEl.querySelector<HTMLElement>(`[data-hwnd="${parentHwnd}"]`);
						if (parentEl) return parentEl;
					}
				}
				return stageEl;
			},
			stompProxyUrl: (url) => rewriteStudioWebView2Url(url),
			onNavigationStarting: (controllerId, uri) => {
				const iframeUrl = rewriteStudioWebView2Url(uri);
				diag.webView2Navigations.push({ controllerId, guestUrl: uri, iframeUrl });
				if (diag.webView2Navigations.length > 50) diag.webView2Navigations.shift();
				console.info('[vibestudio] WebView2 Navigate (ctrl=%d): %s -> %s', controllerId, uri, iframeUrl);
				if (/^roblox-studio-auth(?:-in)?:/i.test(uri) && kernelRef) {
					const delivery = deliverRobloxStudioAuthCallback(kernelRef, uri);
					diag.lastOAuthDelivery = { ...delivery, callbackPrefix: uri.split('?')[0] };
					console.info('[vibestudio] WebView2 OAuth callback delivery:', delivery);
					return true;
				}
				// Intercept Studio's OAuth authorize URL before setting iframe.src:
				// /oauth/v1/authorize responds 302 -> roblox-studio-auth-in:/?code=...,
				// which an iframe cannot read back and which triggers Chromium's
				// external protocol handler (SIGTRAP in headless Chrome).
				if (STUDIO_OAUTH_AUTHORIZE_RE.test(iframeUrl) && kernelRef) {
					runStudioOAuthAuthorize(iframeUrl, kernelRef, 'WebView2', controllerId);
					return true;
				}
				return false;
			},
			onLaunchingExternalUriScheme: (_controllerId, uri) => {
				if (/^roblox-studio-auth(?:-in)?:/i.test(uri) && kernelRef) {
					const delivery = deliverRobloxStudioAuthCallback(kernelRef, uri);
					diag.lastOAuthDelivery = { ...delivery, callbackPrefix: uri.split('?')[0] };
					console.info('[vibestudio] WebView2 external URI OAuth delivery:', delivery);
					return true;
				}
				return false;
			},
		});

		const showStandaloneToast = (summary: string, body: string): void => {
			try {
				window.dispatchEvent(
					new CustomEvent('vibeos:notify', {
						detail: { summary, body, appName: 'Roblox Studio', urgency: 'normal' },
					}),
				);
			} catch {
				// Ignore dispatch errors in restricted contexts.
			}
			if (typeof document === 'undefined' || !document.body) return;
			const toast = document.createElement('div');
			toast.setAttribute('role', 'status');
			toast.style.cssText =
				'position:fixed;right:16px;bottom:16px;z-index:100000;max-width:340px;padding:10px 14px;border-radius:6px;background:rgba(20,22,27,0.94);color:#f7f7f8;border:1px solid #3f3f46;box-shadow:0 8px 24px rgba(0,0,0,0.45);font:500 12px/1.4 sans-serif;';
			const strong = document.createElement('div');
			strong.style.fontWeight = '600';
			strong.textContent = summary;
			const msg = document.createElement('div');
			msg.style.opacity = '0.88';
			msg.textContent = body;
			toast.append(strong, msg);
			document.body.appendChild(toast);
			setTimeout(() => toast.remove(), 4500);
		};

		const hasActiveUserActivation = (kind: 'file' | 'folder'): boolean => {
			const nav = navigator as Navigator & { userActivation?: { isActive?: boolean } };
			if (nav.userActivation && nav.userActivation.isActive !== true) {
				showStandaloneToast(
					kind === 'folder' ? 'Folder picker blocked' : 'File picker blocked',
					'Click inside the Studio window before opening a file dialog.',
				);
				return false;
			}
			return true;
		};

		const pickBrowserFile = async (
			req: { mode: 'open' | 'save'; title?: string; defaultFile?: string; defaultExt?: string; filters?: ReadonlyArray<{ name: string; patterns: readonly string[] }> },
		): Promise<string | null> => {
			if (!hasActiveUserActivation('file')) return null;
			const sanitizeName = (raw: string): string =>
				raw.replace(/^.*[\\/]/, '').replace(/[^A-Za-z0-9._ -]/g, '_') || 'place.rbxl';
			const docsWinDir = 'C:\\Users\\user\\Documents';
			if (req.mode === 'save') {
				const base = sanitizeName(
					req.defaultFile || (req.defaultExt ? `untitled.${req.defaultExt.replace(/^\./, '')}` : 'untitled.rbxl'),
				);
				return `${docsWinDir}\\${base}`;
			}
			const acceptExts: string[] = [];
			for (const f of req.filters ?? []) {
				for (const p of f.patterns ?? []) {
					const m = p.match(/(\.[A-Za-z0-9]+)$/);
					if (m && !acceptExts.includes(m[1])) acceptExts.push(m[1]);
				}
			}
			const winWithPicker = window as Window & {
				showOpenFilePicker?: (opts?: { multiple?: boolean; types?: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<Array<{ getFile(): Promise<File> }>>;
			};
			let pickedFile: File | null = null;
			if (typeof winWithPicker.showOpenFilePicker === 'function') {
				try {
					const handles = await winWithPicker.showOpenFilePicker({
						multiple: false,
						...(acceptExts.length > 0
							? { types: [{ description: 'Roblox Files', accept: { 'application/octet-stream': acceptExts } }] }
							: {}),
					});
					pickedFile = handles[0] ? await handles[0].getFile() : null;
				} catch {
					return null;
				}
			} else if (typeof document !== 'undefined' && document.body) {
				pickedFile = await new Promise<File | null>((resolve) => {
					const input = document.createElement('input');
					input.type = 'file';
					if (acceptExts.length > 0) input.accept = acceptExts.join(',');
					input.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
					let done = false;
					const finish = (file: File | null) => {
						if (done) return;
						done = true;
						window.removeEventListener('focus', onFocusBack);
						input.remove();
						resolve(file);
					};
					const onFocusBack = () => {
						setTimeout(() => finish(input.files?.[0] ?? null), 300);
					};
					input.addEventListener('change', () => finish(input.files?.[0] ?? null));
					input.addEventListener('cancel', () => finish(null));
					window.addEventListener('focus', onFocusBack);
					document.body.appendChild(input);
					input.click();
				});
			}
			if (!pickedFile) return null;
			const bytes = new Uint8Array(await pickedFile.arrayBuffer());
			const safeName = sanitizeName(pickedFile.name);
			const winPath = `${docsWinDir}\\${safeName}`;
			const posixPath = ntKernel.objectManager.windowsToPosix(winPath);
			await memFs.writeFileBytes(posixPath, bytes);
			return winPath;
		};

		const qsgRenderLoopParam = new URLSearchParams(window.location.search).get('qsg_render_loop');
		const qsgRenderLoop =
			(qsgRenderLoopParam && qsgRenderLoopParam.trim()) ||
			String((globalThis as { __VIBE_QSG_RENDER_LOOP?: unknown }).__VIBE_QSG_RENDER_LOOP || '').trim() ||
			'threaded';
		const hostWebGL2 = isHostWebGL2Available();
		const qtLoggingRules = 'qt.scenegraph.*=true;qt.quick.*=true;qt.qpa.gl=true';
		const runtimeEnv: Record<string, string> = {
			QSG_INFO: '1',
			QT_LOGGING_RULES: qtLoggingRules,
		};
		if (hostWebGL2) {
			runtimeEnv.QT_OPENGL = 'angle';
			runtimeEnv.QSG_RENDER_LOOP = qsgRenderLoop;
			runtimeEnv.QML_FORCE_THREADED_RENDERER = '1';
		}
		const hleKernel = new X86HleKernel({
			kernel: ntKernel,
			commandLine: '"C:\\RobloxStudio\\RobloxStudioBeta.exe"',
			pid: 1200,
			compatProfile: 'win10',
			jitTiering: useWasmHleEngine ? 'interp-only' : 'eager',
			jitDeferJs: false,
			memoryMb: useWasmHleEngine ? 16 : 256,
			maxMemoryMb: 1536,
			env: runtimeEnv,
			netTransport: createFetchWinNetTransport((url, init) => {
				const reqInit: RequestInit = { ...init };
				try {
					const parsed = new URL(url, window.location.origin);
					if (parsed.origin === window.location.origin) {
						reqInit.credentials = 'include';
					}
				} catch {
					// keep default credentials for non-URL inputs
				}
				return fetch(url, reqInit);
			}),
			webView2HostAdapter: wv2Host,
			callbacks: {
				onStderr: (text) => {
					if (text) {
						console.warn('[studio-stderr]', text);
						for (const rawLine of text.split(/\r?\n/)) {
							const line = rawLine.trim();
							if (!line) continue;
							diag.guestLogs.push(line);
							if (diag.guestLogs.length > 2000) diag.guestLogs.shift();
						}
					}
				},
				onFileDialog: (req) => pickBrowserFile(req),
				onBrowseFolder: async () => {
					if (!hasActiveUserActivation('folder')) return null;
					const winWithDir = window as Window & {
						showDirectoryPicker?: () => Promise<{ name: string }>;
					};
					if (typeof winWithDir.showDirectoryPicker !== 'function') return null;
					try {
						const handle = await winWithDir.showDirectoryPicker();
						const safeDir = (handle?.name || 'Documents').replace(/[^A-Za-z0-9._ -]/g, '_');
						return `C:\\Users\\user\\Documents\\${safeDir}`;
					} catch {
						return null;
					}
				},
				onShellExecute: (req) => {
					diag.lastShellExecute = {
						verb: req.verb,
						file: req.file,
						parameters: req.parameters,
					};
					const targetUrl = req.file.trim().replace(/^"(.*)"$/, '$1').trim();
					console.info('[vibestudio] ShellExecute:', req.verb, targetUrl, req.parameters);
					if (STUDIO_OAUTH_AUTHORIZE_RE.test(targetUrl)) {
						runStudioOAuthAuthorize(targetUrl, hleKernel, 'ShellExecute');
					}
					return true;
				},
				onWindowTreeUpdate: (tree) => {
					syncTreeStats(tree);
					renderer.renderWindowTree(tree);
					wv2Host.syncContainers?.();
					const loginModalVisible = Boolean(findStudioLoginModalWindow(tree.windows));
					if (
						(!snapshotPlan.autoLogin || !loginModalVisible) &&
						tree.windows.some((w) => w.visible && w.parentHwnd === 0)
					) {
						dismissLoader();
					}
				},
				onFramebufferUpdate: (hwnd, width, height, rgba) => {
					diag.framebufferUpdates += 1;
					diag.lastFramebuffer = { hwnd, width, height };
					renderer.updateFramebuffer(hwnd, width, height, rgba);
				},
				onExit: (exitCode) => {
					diag.exited = true;
					diag.exitCode = exitCode;
				},
			},
		});

		kernelRef = hleKernel;
		let wasmEngine: WasmHleEngine | null = null;
		if (useWasmHleEngine) {
			if (!vibeHleExports) {
				throw new Error(`WASM engine required for ${window.location.pathname} but ${VIBE_HLE_WASM_URL} did not load`);
			}
			const snapshotMemMb = Math.ceil((decodedSnapshot.header?.mem?.byteLength ?? 0) / (1024 * 1024));
			const initialWasmMb = Math.min(1024, Math.max(320, snapshotMemMb));
			wasmEngine = new WasmHleEngine(vibeHleExports, initialWasmMb, 1024);
			wasmEngine.attachToKernel(hleKernel, { registerFastHle: true });
		}

		await hleKernel.win32.gdi.fontsReady();
		restoreX86HleSnapshot(hleKernel, decodedSnapshot, {
			queueActivation: true,
			emitCallbacks: false,
		});
		// Keep hotThreshold=24 for Studio's large codebase (2.35M insns / 0.29 MIPS vs 1.72M / 0.21 MIPS at 8 during Baseplate IDE open).
		if (!useWasmHleEngine) {
			hleKernel.cpu.jit.hotThreshold = 24;
		}
		// Release decompressed snapshot backing buffers immediately so ~1.1 GB is GC-eligible.
		if (decodedSnapshot.pageChunks) decodedSnapshot.pageChunks.length = 0;
		decodedSnapshot.pageBlob = new Uint8Array(0);
		decodedSnapshot.bitmapBlob = new Uint8Array(0);
		if (decodedSnapshot.heapBlob) decodedSnapshot.heapBlob = new Uint8Array(0);
		// Re-apply runtime Qt/ANGLE env overrides after snapshot restore, because
		// restoreX86HleSnapshot clears and overwrites kernel.win32.env with the baked env.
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
		// Forward guest OutputDebugStringA/W (Roblox Studio FLog lines) to the browser console and diag.guestLogs.
		let startPageResumeCtrl: StudioStartPageResumeController | null = null;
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
						diag.guestLogs.push(line);
						if (diag.guestLogs.length > 2000) diag.guestLogs.shift();
						if (/plugin|toolbox|assetmanager|gst|dock/i.test(line)) {
							diag.pluginLogs.push(line);
							if (diag.pluginLogs.length > 200) diag.pluginLogs.shift();
						}
						startPageResumeCtrl?.onGuestLog(line);
						console.info('[studio-guest]', line);
					}
				}
			}
			return origDispatch(cpu, thunkAddr);
		};
		diag.getGuestInputState = () => hleKernel.win32.getMouseInputState();
		diag.getWindowTree = () => hleKernel.getWindowTreeSnapshot();
		diag.getBakeState = () => ({
			guiEip: hleKernel.cpu.eip >>> 0,
			exited: hleKernel.win32.exited,
			exitCode: hleKernel.win32.exitCode,
			cachedGfxMode: hleKernel.mem.readU32(0x05cb8b04),
			msgQueueLen: Array.isArray(hleKernel.win32.messageQueue) ? hleKernel.win32.messageQueue.length : 0,
			instructionCount: hleKernel.cpu.instructionCount,
		});
		diag.exportHleSnapshot = () => encodeHleSnapshot(saveX86HleSnapshot(hleKernel));
		diag.getWebGL2Stats = () => hleKernel.win32.graphics.getWebGL2Stats();
		diag.getEglStats = () => hleKernel.win32.libernt.win3d.getEglStats();
		const syncLocalGlApi = {
			diag,
			get webgl2() {
				return hleKernel.win32.graphics.getWebGL2Stats();
			},
			get egl() {
				return hleKernel.win32.libernt.win3d.getEglStats();
			},
			getWebGL2Stats: diag.getWebGL2Stats,
			getEglStats: diag.getEglStats,
		};
		(window as unknown as Record<string, unknown>).__VIBESTUDIO__ = {
			...((window as unknown as Record<string, unknown>).__VIBESTUDIO__ as Record<string, unknown> | undefined),
			...syncLocalGlApi,
		};
		diag.getWasmStats = () => {
			if (!wasmEngine) return null;
			const fb = wasmEngine.getFramebufferView();
			return {
				totalBursts: wasmEngine.totalBursts,
				totalWasmInsns: wasmEngine.totalWasmInsns,
				totalFastHleHits: wasmEngine.totalFastHleHits,
				totalJsHleExits: wasmEngine.totalJsHleExits,
				totalFaultExits: wasmEngine.totalFaultExits,
				totalFbUpdates: wasmEngine.totalFbUpdates,
				fbWidth: fb.width,
				fbHeight: fb.height,
				fbPtr: fb.ptr,
				fbByteLen: fb.byteLen,
			};
		};
		renderer.attachToKernel(hleKernel);
		const restoredTree = hleKernel.getWindowTreeSnapshot();
		syncTreeStats(restoredTree);
		renderer.renderWindowTree(restoredTree);
		const restoredHasLoginModal = Boolean(findStudioLoginModalWindow(restoredTree.windows));
		if (snapshotPlan.autoLogin && restoredHasLoginModal) {
			const displayName = snapshotPlan.user?.displayName || snapshotPlan.user?.name || 'Roblox';
			setStatus(96, `Signing in to Roblox Studio as ${displayName}...`, `userId=${snapshotPlan.user?.id ?? 0}`);
		} else if (directPlaceLaunch && !usedPrebakedPlaceSnapshot) {
			setStatus(95, directOpeningLabel, `placeId=${launchConfig.placeId ?? ''}`);
		} else {
			diag.directPlaceState = directPlaceLaunch ? 'ready' : 'idle';
			dismissLoader(true);
		}
		renderer.focusPrimaryWindow();

		const stageResizeSync = createEmbeddedStageResizeSync({
			stage: stageEl,
			kernel: hleKernel,
			renderer,
			onResizeApplied: (result) => {
				diag.lastResize = result;
			},
		});

		let activeClientOverlay: { el: HTMLDivElement; stop: () => Promise<void> } | null = null;
		const closeActiveClientOverlay = (): void => {
			if (!activeClientOverlay) return;
			const cur = activeClientOverlay;
			activeClientOverlay = null;
			cur.el.remove();
			void cur.stop();
		};
		const mountWebClientOverlay = (res: RobloxClientHandoffResult): void => {
			closeActiveClientOverlay();
			if (!res.ok || !res.playFrameUrl) return;
			const wrap = document.createElement('div');
			wrap.className = 'roblox-studio-client-overlay';
			wrap.style.cssText =
				'position:fixed;inset:24px;z-index:9999;display:flex;flex-direction:column;background:#0a0c10;border:1px solid #335fff;border-radius:8px;overflow:hidden;box-shadow:0 16px 48px rgba(0,0,0,0.65);';
			const bar = document.createElement('div');
			bar.style.cssText =
				'display:flex;align-items:center;justify-content:space-between;padding:6px 12px;background:#14161b;color:#f7f7f8;font:600 13px/1.2 sans-serif;';
			const titleEl = document.createElement('span');
			titleEl.textContent = res.room?.title || 'Roblox Client (WebClient.wasm)';
			const closeBtn = document.createElement('button');
			closeBtn.type = 'button';
			closeBtn.textContent = 'Stop Test';
			closeBtn.style.cssText =
				'padding:4px 10px;border:0;border-radius:4px;background:#e53935;color:#fff;font:600 12px sans-serif;cursor:pointer;';
			closeBtn.addEventListener('click', closeActiveClientOverlay);
			bar.append(titleEl, closeBtn);
			const iframe = document.createElement('iframe');
			iframe.src = res.playFrameUrl;
			iframe.style.cssText = 'flex:1;width:100%;border:0;background:#000;';
			iframe.setAttribute('allow', 'cross-origin-isolated; fullscreen; pointer-lock');
			wrap.append(bar, iframe);
			document.body.appendChild(wrap);
			activeClientOverlay = { el: wrap, stop: res.stop };
		};
		const unregisterTestMode = onRobloxTestModeLaunch((event: RobloxStudioTestModeLaunchEvent) => {
			void handoffStudioPlaceToWebClient(event, {
				ntKernel,
				fetchImpl: (input, init) => fetch(input, init),
				baseUrlOverride: window.location.origin,
				fallbackPlace: 'baseplate',
			}).then((res) => {
				diag.lastTestModeHandoff = {
					ok: res.ok,
					stage: res.stage,
					instanceId: event.instanceId,
					task: event.task,
					localPlaceFile: event.localPlaceFile,
					roomId: res.room?.id,
					place: res.room?.place,
					instanceCount: res.join?.instanceCount,
					playFrameUrl: res.playFrameUrl,
					usedFallbackPlace: res.usedFallbackPlace,
					error: res.error,
				};
				if (res.ok && res.playFrameUrl) {
					console.info(
						'[vibestudio] Test Mode -> WebClient.wasm ready (room=%s place=%s instances=%d)',
						res.room?.id,
						res.room?.place,
						res.join?.instanceCount ?? 0,
					);
					mountWebClientOverlay(res);
				} else {
					console.warn('[vibestudio] Test Mode -> WebClient.wasm handoff failed:', diag.lastTestModeHandoff);
				}
			}).catch((err: unknown) => {
				const message = err instanceof Error ? err.message : String(err);
				diag.lastTestModeHandoff = {
					ok: false,
					stage: 'error',
					instanceId: event.instanceId,
					task: event.task,
					localPlaceFile: event.localPlaceFile,
					error: message,
				};
				console.warn('[vibestudio] Test Mode -> WebClient.wasm handoff rejected:', message);
			});
		});

		window.addEventListener('beforeunload', () => {
			startPageResumeCtrl?.stop();
			unregisterTestMode();
			closeActiveClientOverlay();
			stageResizeSync.dispose();
		});

		diag.resumeMs = Math.round(performance.now() - tRestore0);
		diag.stage = 'running';
		console.info(
			'[vibestudio] resumed RobloxStudioBeta.exe snapshot in %d ms (build=%s, windows=%d, visible=%d, osWasm=%d/%d, builtInPlugins=%d, standalonePlugins=%d, ribbonXml=%s)',
			diag.resumeMs,
			VIBESTUDIO_BUILD_ID,
			diag.windowCount,
			diag.visibleWindowCount,
			diag.osWasmLoaded,
			diag.osWasmTotal,
			diag.builtInPluginsIndexed,
			diag.standalonePluginsIndexed,
			String(diag.hasRibbonXml),
		);

		const bootConfig = getInteractiveBootConfig(60 * 1024 * 1024);
		hleKernel.stepLoop({
			maxInstructionsPerFrame: bootConfig.maxInstructionsPerFrame,
			maxWallMs: bootConfig.maxWallMs,
			bootMaxInstructionsPerFrame: 250_000,
			bootMaxWallMs: 8,
			frameIntervalMs: bootConfig.frameIntervalMs,
			onExit: (result: X86HleRunResult) => {
				startPageResumeCtrl?.stop();
				stageResizeSync.dispose();
				diag.exited = true;
				diag.exitCode = result.exitCode;
				diag.instructions = result.instructions;
				diag.stage = 'exited';
			},
			onError: (err: unknown) => {
				startPageResumeCtrl?.stop();
				diag.stage = 'error';
				diag.error = err instanceof Error ? err.message : String(err);
				console.error('[vibestudio] runtime error:', err);
			},
		});

		// Host-side Start Page resume action: runs after snapshot restore, theme XML write,
		// mountedCwdWin setup, and once the guest GUI thread reaches idle at 0xf10003e0
		// with the template model populated. Calls StartPageQmlController::showStartPage()
		// (VA 0x02e75700, ECX = 0x05f66528) once per session.
		startPageResumeCtrl = createStudioStartPageResumeController({
			kernel: hleKernel,
			prebakedAuthenticated:
				diag.authMode === 'guest-prebaked-auth' || diag.snapshotStage === 'authenticated',
			getFramebufferUpdates: () => diag.framebufferUpdates,
			onStateChange: (st) => {
				diag.startPageResume = st;
			},
			log: (msg) => {
				console.info(msg);
			},
		});
		diag.startPageResume = startPageResumeCtrl.getState();
		diag.triggerStartPageResume = (force = false) => startPageResumeCtrl!.triggerNow(force);
		diag.refreshTemplateModel = (force = true) => startPageResumeCtrl!.refreshTemplateModel(force);
		startPageResumeCtrl.start();

		// Drive the real guest main window (0x10024) to fill #studio-stage and re-center any login modal.
		stageResizeSync.syncNow();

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
			const viewKey = launchConfig.initialView?.toLowerCase() ?? '';
			const panelKey = launchConfig.initialPanel?.toLowerCase() ?? '';
			if (!viewKey && !panelKey) return;

			const tree = hleKernel.getWindowTreeSnapshot();
			const mainWin =
				tree.windows.find((w) => w.parentHwnd === 0 && w.visible && /roblox studio/i.test(w.text || '')) ??
				tree.windows.find((w) => w.parentHwnd === 0 && w.visible);
			if (!mainWin) return;
			const hwnd = mainWin.hwnd;

			const clickMain = (x: number, y: number, delayMs = 0): void => {
				const run = () => {
					hleKernel.injectMouseEvent(hwnd, 'move', x, y, 0);
					hleKernel.injectMouseEvent(hwnd, 'ldown', x, y, 1);
					window.setTimeout(() => {
						hleKernel.injectMouseEvent(hwnd, 'lup', x, y, 0);
					}, 60);
				};
				if (delayMs > 0) window.setTimeout(run, delayMs);
				else run();
			};
			const tapKey = (vk: number, delayMs = 0): void => {
				const run = () => {
					hleKernel.injectKeyEvent(hwnd, 'down', vk, 0);
					window.setTimeout(() => {
						hleKernel.injectKeyEvent(hwnd, 'up', vk, 0);
					}, 60);
				};
				if (delayMs > 0) window.setTimeout(run, delayMs);
				else run();
			};

			if (panelKey === 'play') {
				diag.initialActionApplied = true;
				diag.initialActionTarget = 'panel:play';
				console.info('[vibestudio] applying initial panel=play (F5) on 0x%s', hwnd.toString(16));
				tapKey(0x74 /* VK_F5 */, 400);
				return;
			}
			if (panelKey) {
				const viewTab = RIBBON_TAB_COORDS.view;
				const panelBtn = VIEW_PANEL_COORDS[panelKey];
				diag.initialActionApplied = true;
				diag.initialActionTarget = `panel:${panelKey}`;
				console.info(
					'[vibestudio] applying initial panel=%s via VIEW tab (%d,%d) + button (%s) on 0x%s',
					panelKey,
					viewTab.x,
					viewTab.y,
					panelBtn ? `${panelBtn.x},${panelBtn.y}` : 'none',
					hwnd.toString(16),
				);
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
				console.info(
					'[vibestudio] applying initial view=%s via real Ribbon tab click (%d,%d) on 0x%s',
					viewKey,
					tabCoord.x,
					tabCoord.y,
					hwnd.toString(16),
				);
				clickMain(tabCoord.x, tabCoord.y, 400);
			}
		};

		// Direct-to-map zero-flash launch: when using the Start Page snapshot for a
		// direct /studiowin/<placeId|slug> route, keep #studio-loader opaque over
		// #studio-stage, trigger the real template click on 0x10078, and reveal only
		// after the IDE / 3D viewport paints (with a safe fallback timeout).
		const autoOpenBaseplateForAction =
			!directPlaceLaunch &&
			!usedPrebakedPlaceSnapshot &&
			Boolean(launchConfig.initialView || launchConfig.initialPanel);
		if ((directPlaceLaunch || autoOpenBaseplateForAction) && !usedPrebakedPlaceSnapshot) {
			const baselineWindows = diag.windowCount;
			let ideReadyFbBaseline: number | null = null;
			let clickTriggered = false;
			let revealed = false;
			const revealDirectPlace = (reason: string): void => {
				if (revealed) return;
				revealed = true;
				diag.directPlaceState = 'ready';
				console.info('[vibestudio] revealing direct place stage (%s)', reason);
				dismissLoader(true);
				if (reason !== 'missing-qml-window') {
					applyInitialLaunchAction();
				}
			};
			const fallbackRevealTimer = window.setTimeout(() => {
				revealDirectPlace('timeout');
			}, 180_000);
			const pollReady = (): void => {
				if (revealed || diag.stage !== 'running') {
					window.clearTimeout(fallbackRevealTimer);
					return;
				}
				const ideLogReady = diag.guestLogs.some((line) =>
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
					window.clearTimeout(fallbackRevealTimer);
					revealDirectPlace(newIdeWindow ? 'ide-window' : 'ide-log-painted');
					return;
				}
				window.setTimeout(pollReady, 250);
			};
			window.setTimeout(() => {
				if (clickTriggered || diag.stage !== 'running') return;
				clickTriggered = true;
				const tree = hleKernel.getWindowTreeSnapshot();
				const qmlWin = tree.windows.find((w) => w.hwnd === 0x10078 && w.visible);
				if (!qmlWin) {
					revealDirectPlace('missing-qml-window');
					return;
				}
				const idx = launchConfig.templateIndex !== null && launchConfig.templateIndex >= 0
					? launchConfig.templateIndex
					: 0;
				const col = idx % 7;
				const row = Math.floor(idx / 7);
				const cardX = 205 + col * 172;
				const cardY = 220 + row * 226;
				console.info(
					'[vibestudio] directPlaceLaunch clicking template idx=%d at (%d,%d) on 0x10078 (placeId=%s)',
					idx,
					cardX,
					cardY,
					launchConfig.placeId ?? 'unknown',
				);
				hleKernel.injectMouseEvent(0x10078, 'move', cardX, cardY, 0);
				hleKernel.injectMouseEvent(0x10078, 'ldown', cardX, cardY, 1);
				window.setTimeout(() => {
					hleKernel.injectMouseEvent(0x10078, 'lup', cardX, cardY, 0);
					pollReady();
				}, 80);
			}, 1500);
		} else if (launchConfig.initialView || launchConfig.initialPanel) {
			if (usedPrebakedPlaceSnapshot) {
				window.setTimeout(() => applyInitialLaunchAction(), 600);
			} else {
				const pollActionReady = (): void => {
					if (diag.initialActionApplied || diag.stage !== 'running') return;
					const ideLogReady = diag.guestLogs.some((line) =>
						/RobloxIDEDoc::activate|openPlaceSessionConfigWithStream\s*-\s*end|RobloxMainWindow::showTabWidgets/i.test(line),
					);
					if (ideLogReady) {
						applyInitialLaunchAction();
						return;
					}
					window.setTimeout(pollActionReady, 500);
				};
				window.setTimeout(pollActionReady, 1000);
			}
		}

		// For signed-in roblox.in.net users (id > 1), automatically drive the real
		// "Login via Browser" OAuth pipe flow on the top-level login modal using their real session cookie.
		if (snapshotPlan.autoLogin && restoredHasLoginModal) {
			const triggerAutoLogin = () => {
				if (diag.autoLoginTriggered || diag.stage !== 'running') return;
				const tree = hleKernel.getWindowTreeSnapshot();
				const loginWin = findStudioLoginModalWindow(tree.windows);
				if (!loginWin) {
					dismissLoader();
					return;
				}
				const loginHwnd = loginWin.hwnd;
				diag.autoLoginTriggered = true;
				console.info(
					'[vibestudio] auto-triggering real OAuth browser login on 0x%s for user=%s (id=%d)',
					loginHwnd.toString(16),
					snapshotPlan.user?.name ?? 'unknown',
					snapshotPlan.user?.id ?? 0,
				);
				hleKernel.injectMouseEvent(loginHwnd, 'move', 183, 121, 0);
				hleKernel.injectMouseEvent(loginHwnd, 'ldown', 183, 121, 1);
				setTimeout(() => {
					hleKernel.injectMouseEvent(loginHwnd, 'lup', 183, 121, 0);
				}, 80);
				setTimeout(() => {
					dismissLoader();
				}, 25_000);
			};
			setTimeout(triggerAutoLogin, 900);
		}

		// Bind pre-compiled Studio AOT .wasm.br modules (9 real PE32 binaries, 32 parts,
		// 1,898,541 blocks, 28.27 MiB Brotli) against restored PE modules. Enabled by default;
		// pass ?aot=0 to disable.
		if (!useWasmHleEngine && searchParams.get('aot') !== '0') {
			void bindStudioAotModules({
				indexUrl: `${STUDIO_BUNDLE_URL_PREFIX}aot/aot-index.json`,
				loadedModules: hleKernel.win32.loadedModules,
				mem: hleKernel.mem,
				attachModule: (mod) => hleKernel.cpu.jit.attachAotModule(mod),
				fetchImpl: (input, init) => fetch(input, init),
			}).then((aotRes) => {
				diag.aotModulesLoaded = aotRes.modulesLoaded;
				diag.aotBlocksCount = aotRes.blocksCount;
				if (aotRes.modulesLoaded > 0) {
					console.info(
						'[vibestudio] bound %d AOT WASM module(s) (%d blocks): %s',
						aotRes.modulesLoaded,
						aotRes.blocksCount,
						aotRes.matchedNames.join(', '),
					);
				}
			});
		}

		const updateInstr = () => {
			if (diag.stage === 'running') {
				try {
					diag.instructions = hleKernel.cpu.instructionCount;
					const jitStats = hleKernel.cpu.jit.getStats();
					diag.aotModulesLoaded = jitStats.aotModulesLoaded ?? diag.aotModulesLoaded;
					diag.aotInsns = jitStats.aotInsns ?? 0;
					const totalJit = (jitStats.jitInsns ?? 0) + (jitStats.interpInsns ?? 0);
					diag.aotHitPct = totalJit > 0
						? Math.round((diag.aotInsns / totalJit) * 10000) / 100
						: 0;
				} catch {
					// ignore
				}
				setTimeout(updateInstr, 500);
			}
		};
		setTimeout(updateInstr, 500);
	} catch (err) {
		diag.stage = 'error';
		diag.error = err instanceof Error ? err.message : String(err);
		console.error('[vibestudio] boot failed:', err);
		setStatus(
			100,
			`Studio load failed: ${diag.error}`,
			`isolated=${diag.crossOriginIsolated} sab=${diag.hasSharedArrayBuffer}`,
		);
	}
}

void bootRobloxStudio();
