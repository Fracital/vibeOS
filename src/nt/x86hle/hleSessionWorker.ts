// Worker entry for one Win32 HRT session: the NtKernel, the x86 CPU, both JITs, the AOT
// modules, the Win32 subsystem and GDI all run here, so every Win32 program gets its own
// core and a busy or hung program never stalls the desktop. The page
// (src/dom/win32SessionWorker.ts) keeps the DOM, serves the file systems and dialogs,
// and paints the window trees and framebuffers this worker posts.

import { NtKernel } from '../ntoskrnl';
import { mountAnyHiveLazy } from '../cregParser';
import type { NtFsLike, NtFsStat } from '../types';
import { restoreAppSnapshot } from './appSnapshot';
import { restoreX86HleSnapshotAsync, type HleSnapshot } from './hleSnapshot';
import { bindStudioAotModules } from './aotWasmLoader';
import { enableStudioDefaultDockLayoutFlags, enableStudioLocalCoreScriptsFlag } from './robloxDockLayout';
import { deliverRobloxStudioAuthCallback, onRobloxTestModeLaunch } from './robloxAuthPipe';
import type {
	HleSessionFsTarget,
	HleSessionHostInput,
	HleSessionInit,
	HleSessionRpcOp,
	HleSessionToPage,
	HleSessionToWorker,
} from './hleSessionProtocol';
import type { LiveWin32ProcessInfo, LiberNtSystemProvider } from './liberntDlls';
import {
	X86HleKernel,
	computeFramebufferHash,
	getInteractiveBootConfig,
	normalizeOpaqueRgbaInPlace,
	type X86HleStepLoopHandle,
} from './runner';
import { createFetchWinNetTransport } from './winNet';
import { defaultWinNetStreamOpener } from './wispStream';
import { ensureOsWasmModulesInitialized } from './osWasmInit';
import type {
	VirtualHostMapping,
	WebView2Color,
	WebView2HostAdapter,
	WebView2HostCallbacks,
	WebView2Rect,
} from './webview2';
import {
	RobloxViewportBridge,
	type RobloxDeltaEvent,
} from './robloxViewportBridge';
import {
	buildStudioMimePayload,
	hasRobloxBinaryMagic,
	mapCanvasPointerToQogre,
	ToolboxDragController,
	translateKeyEvent,
	translatePointerEvent,
	translateWheelEvent,
	type DomKeyEventLike,
	type DomPointerEventLike,
	type DomWheelEventLike,
	type StudioAssetKind,
} from './robloxToolboxDnd';
import type { Win32MessageBoxEvent } from './win32Hle';

const scope = (typeof self !== 'undefined' ? self : globalThis) as unknown as {
	postMessage?: (msg: HleSessionToPage, transfer?: Transferable[]) => void;
	onmessage: ((ev: MessageEvent<HleSessionToWorker>) => void) | null;
};

let nextRpcId = 1;
const pendingRpc = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function rpc<T>(op: HleSessionRpcOp, args: unknown[], transfer: Transferable[] = []): Promise<T> {
	const id = nextRpcId++;
	return new Promise<T>((resolve, reject) => {
		pendingRpc.set(id, { resolve: resolve as (v: unknown) => void, reject });
		scope.postMessage?.({ type: 'rpc', id, op, args }, transfer);
	});
}

// NtFsLike over the page's file systems: every call is one round trip, which costs well
// under a millisecond while the page is idle and keeps a single source of truth for
// the user's files and the NT prefix
function remoteFs(target: HleSessionFsTarget): NtFsLike {
	const call = <T>(op: string, ...args: unknown[]) => rpc<T>('fs', [target, op, ...args]);
	return {
		readFile: (p) => call<string>('readFile', p),
		writeFile: (p, d) => call<void>('writeFile', p, d),
		readFileBytes: (p) => call<Uint8Array>('readFileBytes', p),
		writeFileBytes: (p, d) => call<void>('writeFileBytes', p, d),
		readdir: (p) => call<string[]>('readdir', p),
		mkdir: (p, o) => call<void>('mkdir', p, o),
		rm: (p, o) => call<void>('rm', p, o),
		exists: (p) => call<boolean>('exists', p),
		stat: (p) => call<NtFsStat>('stat', p),
		rename: (a, b) => call<void>('rename', a, b),
	};
}

// fetch through the page's transport (direct fetch, then the Stomp/Wisp proxy), which
// lives on the page because the proxy's service worker and relay socket do
async function remoteFetch(url: string, init?: RequestInit): Promise<Response> {
	let body: ArrayBuffer | string | undefined;
	if (typeof init?.body === 'string') body = init.body;
	else if (init?.body instanceof ArrayBuffer) body = init.body;
	else if (ArrayBuffer.isView(init?.body)) {
		const v = init.body as ArrayBufferView;
		body = v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer;
	}
	const headers: Record<string, string> = {};
	new Headers(init?.headers).forEach((v, k) => {
		headers[k] = v;
	});
	const res = await rpc<{ status: number; statusText: string; headers: Record<string, string>; body: ArrayBuffer }>('net-fetch', [
		url,
		{ method: init?.method ?? 'GET', headers, body },
	]);
	const nullBody = res.status === 204 || res.status === 304 || res.status < 200;
	return new Response(nullBody ? null : res.body, {
		status: res.status >= 200 && res.status <= 599 ? res.status : 200,
		statusText: res.statusText,
		headers: res.headers,
	});
}

let processes: LiveWin32ProcessInfo[] = [];
const systemProvider: LiberNtSystemProvider = {
	listProcesses: () => processes,
	terminateProcess: (pid) => {
		scope.postMessage?.({ type: 'terminate-process', pid });
		return true;
	},
};

let hle: X86HleKernel | null = null;
let loop: X86HleStepLoopHandle | null = null;
// input that arrives while the image is still loading is applied once it is up
const early: HleSessionHostInput[] = [];
// per-HWND last posted framebuffer hash so unchanged frames are never copied or transferred
const lastFramebufferHashes = new Map<number, number>();

// Bridge WebView2 host adapter calls across the worker -> page postMessage boundary.
// DOM iframes and Stomp frames live on the page thread; navigation, message, and
// external-URI-scheme callbacks return via win32-call("__webview2Event", ...).
function createWorkerWebView2HostBridge(): {
	adapter: WebView2HostAdapter;
	handleHostEvent: (args: unknown[]) => void;
	reset: () => void;
} {
	let callbacks: WebView2HostCallbacks = {};
	let nextExecId = 1;
	const pendingExec = new Map<number, (resultJson: string) => void>();

	const postWv2 = (payload: Record<string, unknown>): void => {
		scope.postMessage?.({ type: 'webview2', ...payload } as unknown as HleSessionToPage);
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
		switch (kind) {
			case 'nav-start':
				callbacks.onNavigationStarting?.(controllerId, String(args[2] ?? ''));
				return;
			case 'nav-complete':
				callbacks.onNavigationCompleted?.(
					controllerId,
					String(args[2] ?? ''),
					Boolean(args[3]),
					Number(args[4] ?? 0),
					args[5] !== undefined ? Number(args[5]) : undefined,
				);
				return;
			case 'web-message':
				callbacks.onWebMessageFromPage?.(controllerId, String(args[2] ?? ''), Boolean(args[3]));
				return;
			case 'external-uri':
				callbacks.onLaunchingExternalUriScheme?.(
					controllerId,
					String(args[2] ?? ''),
					String(args[3] ?? ''),
					Boolean(args[4]),
				);
				return;
			case 'exec-result': {
				const requestId = Number(args[2] ?? 0);
				const resultJson = String(args[3] ?? 'null');
				const resolve = pendingExec.get(requestId);
				if (resolve) {
					pendingExec.delete(requestId);
					resolve(resultJson);
				}
				return;
			}
		}
	};

	return {
		adapter,
		handleHostEvent,
		reset: () => {
			callbacks = {};
			for (const resolve of pendingExec.values()) resolve('null');
			pendingExec.clear();
		},
	};
}

const wv2Bridge = createWorkerWebView2HostBridge();

interface WorkerRobloxStudioBridge {
	viewport: RobloxViewportBridge;
	dragController: ToolboxDragController;
	handleCall: (method: string, args: unknown[]) => boolean;
	dispose: () => void;
}

function createWorkerRobloxStudioBridge(): WorkerRobloxStudioBridge {
	const viewport = new RobloxViewportBridge({
		fetchImpl: remoteFetch as ConstructorParameters<typeof RobloxViewportBridge>[0] extends { fetchImpl?: infer F } ? F : never,
	});
	const dragController = new ToolboxDragController();

	const handleCall = (method: string, args: unknown[]): boolean => {
		switch (method) {
			case '__robloxViewportDelta': {
				const delta = args[0] as RobloxDeltaEvent | undefined;
				if (delta && typeof delta === 'object' && 'op' in delta) {
					viewport.enqueueDelta(delta);
				}
				return true;
			}
			case '__robloxViewportCamera': {
				const cframe = args[0] as readonly number[] | undefined;
				const fov = typeof args[1] === 'number' ? args[1] : undefined;
				if (Array.isArray(cframe)) {
					void viewport.syncCamera(cframe, fov).catch(() => {});
				}
				return true;
			}
			case '__robloxViewportSnapshot': {
				const rawBytes = args[0];
				if (rawBytes instanceof Uint8Array || rawBytes instanceof ArrayBuffer) {
					const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
					void viewport.sendSnapshot(bytes).catch(() => {});
				}
				return true;
			}
			case '__robloxQogreEvent': {
				const kind = String(args[0] ?? '');
				const rect = (args[2] as { left: number; top: number; width: number; height: number } | undefined) ?? {
					left: 0,
					top: 0,
					width: 1024,
					height: 640,
				};
				const size = (args[3] as { width: number; height: number } | undefined) ?? {
					width: rect.width,
					height: rect.height,
				};
				const dpr = typeof args[4] === 'number' ? args[4] : 1;
				if (kind === 'pointer' && args[1]) {
					translatePointerEvent(args[1] as DomPointerEventLike, rect, size, dpr);
				} else if (kind === 'wheel' && args[1]) {
					translateWheelEvent(args[1] as DomWheelEventLike, rect, size, dpr);
				} else if (kind === 'key' && args[1]) {
					translateKeyEvent(args[1] as DomKeyEventLike);
				}
				return true;
			}
			case '__robloxToolboxDrop': {
				const rawBytes = args[0];
				const assetKind = (args[1] === 'rbxl' ? 'rbxl' : 'rbxm') as StudioAssetKind;
				const point = (args[2] as { x: number; y: number } | undefined) ?? { x: 0, y: 0 };
				const rect = (args[3] as { left: number; top: number; width: number; height: number } | undefined) ?? {
					left: 0,
					top: 0,
					width: 1024,
					height: 640,
				};
				const size = (args[4] as { width: number; height: number } | undefined) ?? {
					width: rect.width,
					height: rect.height,
				};
				const assetId = typeof args[5] === 'number' ? args[5] : undefined;
				if (rawBytes instanceof Uint8Array || rawBytes instanceof ArrayBuffer) {
					const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
					const payload = buildStudioMimePayload(bytes, assetKind, assetId);
					const mapped = mapCanvasPointerToQogre(point, rect, size, 1);
					if (dragController.getState() === 'dragging') dragController.cancelDrag('replaced');
					dragController.beginDrag(payload, mapped);
					dragController.commitDrop(mapped);
				}
				return true;
			}
			default:
				return false;
		}
	};

	const dispose = (): void => {
		if (dragController.getState() === 'dragging') {
			dragController.cancelDrag('stopped');
		}
		viewport.dispose();
	};

	return { viewport, dragController, handleCall, dispose };
}

let robloxStudioBridge: WorkerRobloxStudioBridge | null = null;
let pendingLaunchPlace: { placeId: string; title: string } | null = null;
let disposeStudioWindowListeners: (() => void) | null = null;
let disposeTestModeListener: (() => void) | null = null;

const ROBLOX_STUDIO_AOT_INDEX_URL = '/roblox-studio/aot/aot-index.json';

function startRobloxStudioAotBind(k: X86HleKernel, indexUrl: string): void {
	if (k.is64Bit || k.win32.loadedModules.size === 0) return;
	void bindStudioAotModules({
		indexUrl,
		loadedModules: k.win32.loadedModules,
		mem: k.mem,
		attachModule: (mod) => k.cpu.attachAotModule(mod),
		fetchImpl: typeof fetch === 'function' ? (input, init) => fetch(input, init) : undefined,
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

export interface HleSessionInitExtended extends HleSessionInit {
	env?: Record<string, string>;
	hleSnapshot?: HleSnapshot;
	bootExeByteLength?: number;
	aotIndexUrl?: string;
}

export function dispatchWorkerRobloxAuthCallback(
	k: Pick<X86HleKernel, 'mem' | 'win32' | 'writeNamedPipe'>,
	uri: string,
	postFn: (msg: HleSessionToPage) => void = post,
): ReturnType<typeof deliverRobloxStudioAuthCallback> {
	const res = deliverRobloxStudioAuthCallback(k, uri);
	postFn({
		type: 'roblox-auth-result',
		uri,
		...res,
	} as unknown as HleSessionToPage);
	return res;
}

export interface UserActivationNavigatorLike {
	readonly userActivation?: { readonly isActive?: boolean } | null;
}

export interface VibeStudioLaunchPlacePayload {
	placeId?: string | number;
	title?: string;
}

export interface VibeStudioDropPlaceDetail {
	name?: string;
	file?: { name?: string; arrayBuffer?: () => Promise<ArrayBuffer> };
	bytes?: ArrayBuffer | Uint8Array | ArrayBufferView;
}

export interface VibeStudioShortcutDetail {
	code?: string;
	ctrl?: boolean;
	shift?: boolean;
	alt?: boolean;
}

export interface StudioWindowLike {
	__vibeStudioLaunchPlace?: VibeStudioLaunchPlacePayload | null;
	__vibeStudioDroppedPlace?: VibeStudioDropPlaceDetail | null;
	__vibeStudioOpenPlace?: ((placeId: string) => void) | null;
	addEventListener?: (type: string, listener: (ev: Event) => void) => void;
	removeEventListener?: (type: string, listener: (ev: Event) => void) => void;
	dispatchEvent?: (ev: Event) => boolean;
}

export function emitHostToast(
	summary: string,
	body: string,
	postFn: (msg: HleSessionToPage) => void = post,
	targetWindow: StudioWindowLike | undefined = typeof window !== 'undefined' ? (window as unknown as StudioWindowLike) : undefined,
): void {
	const detail = {
		summary,
		body,
		appName: 'Roblox Studio',
		urgency: 'normal' as const,
	};
	// Use vibeOS's existing desktop notification bus (src/dom/notificationCenter.ts)
	// when running on a window context.
	if (
		targetWindow &&
		typeof targetWindow.dispatchEvent === 'function' &&
		typeof CustomEvent === 'function'
	) {
		try {
			targetWindow.dispatchEvent(new CustomEvent('vibeos:notify', { detail }));
		} catch {
			// Ignore dispatch errors in restricted contexts.
		}
	}
	// Also post over the worker channel so page hosts can forward to notifyDesktop
	// when this module runs inside a dedicated Web Worker.
	try {
		postFn({ type: 'toast', ...detail } as unknown as HleSessionToPage);
	} catch {
		// Ignore when no worker postMessage port is attached.
	}
}

export async function dispatchWorkerMessageBox(
	event: Win32MessageBoxEvent,
	rpcCall: <T>(op: HleSessionRpcOp, args: unknown[]) => Promise<T>,
	postFallback: (msg: HleSessionToPage) => void,
): Promise<number> {
	try {
		const buttonId = await rpcCall<number | undefined>('message-box' as HleSessionRpcOp, [event]);
		if (typeof buttonId === 'number' && Number.isFinite(buttonId) && buttonId > 0) {
			return buttonId;
		}
		return 1;
	} catch {
		postFallback({ type: 'message-box', event });
		return 1;
	}
}

export async function guardedFilePickerRpc<T>(
	op: 'file-dialog' | 'browse-folder',
	req: unknown,
	rpcCall: <R>(op: HleSessionRpcOp, args: unknown[]) => Promise<R>,
	options?: {
		navigator?: UserActivationNavigatorLike | null;
		postToast?: (summary: string, body: string) => void;
	},
): Promise<T | null> {
	const nav =
		options && 'navigator' in options
			? options.navigator
			: (globalThis.navigator as UserActivationNavigatorLike | undefined);
	if (nav && nav.userActivation && nav.userActivation.isActive !== true) {
		const summary = op === 'browse-folder' ? 'Folder picker blocked' : 'File picker blocked';
		const body = 'Click inside the Studio window before opening a file dialog.';
		if (options?.postToast) {
			options.postToast(summary, body);
		} else {
			emitHostToast(summary, body);
		}
		return null;
	}
	return rpcCall<T | null>(op, [req]);
}

export function mapDomCodeToWin32Vk(code: string | undefined): number {
	if (!code || typeof code !== 'string') return 0;
	if (code.length === 4 && code.startsWith('Key')) {
		const ch = code.charCodeAt(3);
		if (ch >= 0x41 && ch <= 0x5a) return ch;
	}
	if (code.length === 6 && code.startsWith('Digit')) {
		const ch = code.charCodeAt(5);
		if (ch >= 0x30 && ch <= 0x39) return ch;
	}
	if (code.startsWith('F')) {
		const num = Number(code.slice(1));
		if (Number.isInteger(num) && num >= 1 && num <= 12) {
			return 0x6f + num;
		}
	}
	return 0;
}

function sanitizeDroppedPlaceFilename(rawName: string | undefined): string {
	const base = (rawName ?? '').replace(/^.*[\\/]/, '').trim();
	const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_');
	if (!cleaned) return 'dropped.rbxl';
	if (/\.(rbxl|rbxlx)$/i.test(cleaned)) return cleaned;
	return `${cleaned}.rbxl`;
}

async function extractDroppedPlaceBytes(detail: VibeStudioDropPlaceDetail): Promise<Uint8Array | null> {
	const raw = detail.bytes;
	if (raw instanceof Uint8Array) return raw.byteLength > 0 ? raw : null;
	if (raw instanceof ArrayBuffer) return raw.byteLength > 0 ? new Uint8Array(raw) : null;
	if (ArrayBuffer.isView(raw)) {
		return raw.byteLength > 0
			? new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
			: null;
	}
	if (detail.file && typeof detail.file.arrayBuffer === 'function') {
		try {
			const buf = await detail.file.arrayBuffer();
			return buf.byteLength > 0 ? new Uint8Array(buf) : null;
		} catch {
			return null;
		}
	}
	return null;
}

export function normalizeLaunchPlacePayload(
	args: unknown[],
): { placeId: string; title: string } | null {
	const first = args[0];
	let rawPlaceId: unknown;
	let rawTitle: unknown;
	if (first && typeof first === 'object') {
		const obj = first as VibeStudioLaunchPlacePayload;
		rawPlaceId = obj.placeId;
		rawTitle = obj.title;
	} else {
		rawPlaceId = first;
		rawTitle = args[1];
	}
	const placeId = rawPlaceId !== undefined && rawPlaceId !== null ? String(rawPlaceId).trim() : '';
	if (!placeId) return null;
	const title = rawTitle !== undefined && rawTitle !== null ? String(rawTitle).trim() : '';
	return { placeId, title };
}

export function handleStudioLaunchPlace(
	args: unknown[],
	postFn: (msg: HleSessionToPage) => void = post,
): { placeId: string; title: string } | null {
	const normalized = normalizeLaunchPlacePayload(args);
	if (!normalized) return null;
	pendingLaunchPlace = normalized;
	postFn({
		type: 'studio-launch-place',
		placeId: normalized.placeId,
		title: normalized.title,
	} as unknown as HleSessionToPage);
	return normalized;
}

export async function handleStudioDropPlace(
	rawDetail: unknown,
	ctx: {
		kernel: Pick<X86HleKernel, 'kernel'> | null;
		bridge: Pick<WorkerRobloxStudioBridge, 'viewport' | 'dragController'> | null;
		postFn?: (msg: HleSessionToPage) => void;
	},
): Promise<{ name: string; guestPath: string; byteLength: number } | null> {
	if (!rawDetail || typeof rawDetail !== 'object') return null;
	const detail = (
		'detail' in (rawDetail as Record<string, unknown>) &&
		(rawDetail as { detail?: unknown }).detail &&
		typeof (rawDetail as { detail?: unknown }).detail === 'object'
			? (rawDetail as { detail: VibeStudioDropPlaceDetail }).detail
			: rawDetail
	) as VibeStudioDropPlaceDetail;
	const bytes = await extractDroppedPlaceBytes(detail);
	if (!bytes) return null;
	const safeName = sanitizeDroppedPlaceFilename(detail.name ?? detail.file?.name);
	const guestDir = 'C:\\Users\\user\\Documents\\DroppedPlaces';
	const guestPath = `${guestDir}\\${safeName}`;

	if (ctx.kernel) {
		try {
			const posixDir = ctx.kernel.kernel.objectManager.windowsToPosix(guestDir);
			const posixPath = ctx.kernel.kernel.objectManager.windowsToPosix(guestPath);
			await ctx.kernel.kernel.fs.mkdir(posixDir, { recursive: true });
			await ctx.kernel.kernel.fs.writeFileBytes(posixPath, bytes);
		} catch {
			// Continue to bridge notification even if guest FS staging fails.
		}
	}

	if (ctx.bridge) {
		if (hasRobloxBinaryMagic(bytes)) {
			try {
				const payload = buildStudioMimePayload(bytes, 'rbxl');
				const mapped = mapCanvasPointerToQogre(
					{ x: 0, y: 0 },
					{ left: 0, top: 0, width: 1024, height: 640 },
					{ width: 1024, height: 640 },
					1,
				);
				if (ctx.bridge.dragController.getState() === 'dragging') {
					ctx.bridge.dragController.cancelDrag('replaced');
				}
				ctx.bridge.dragController.beginDrag(payload, mapped);
				ctx.bridge.dragController.commitDrop(mapped);
			} catch {
				// Non-fatal if drag controller rejects the payload.
			}
		}
		void ctx.bridge.viewport.sendSnapshot(bytes).catch(() => {});
	}

	const postFn = ctx.postFn ?? post;
	postFn({
		type: 'studio-drop-place',
		name: safeName,
		guestPath,
		byteLength: bytes.byteLength,
	} as unknown as HleSessionToPage);
	return { name: safeName, guestPath, byteLength: bytes.byteLength };
}

export function resolveShortcutTargetHwnd(
	k: Pick<X86HleKernel, 'win32'>,
): number {
	const wins = k.win32.getAllWindows();
	const topVisible = wins.find((w) => w.visible && w.parentHwnd === 0);
	if (topVisible) return topVisible.hwnd;
	const anyVisible = wins.find((w) => w.visible);
	return anyVisible ? anyVisible.hwnd : 0;
}

export function handleStudioShortcut(
	rawDetail: unknown,
	k: Pick<X86HleKernel, 'win32' | 'injectKeyEvent'>,
): boolean {
	if (!rawDetail || typeof rawDetail !== 'object') return false;
	const detail = rawDetail as VibeStudioShortcutDetail;
	const vk = mapDomCodeToWin32Vk(detail.code);
	if (!vk) return false;
	const hwnd = resolveShortcutTargetHwnd(k);
	const ctrl = Boolean(detail.ctrl);
	const shift = Boolean(detail.shift);
	const alt = Boolean(detail.alt);
	const altBit = alt ? 0x20000000 : 0;
	const upFlags = 0xc0000001 | altBit;

	if (ctrl) k.injectKeyEvent(hwnd, 'down', 0x11, 1);
	if (shift) k.injectKeyEvent(hwnd, 'down', 0x10, 1);
	if (alt) k.injectKeyEvent(hwnd, 'down', 0x12, 0x20000001);
	k.injectKeyEvent(hwnd, 'down', vk, 1 | altBit);
	k.injectKeyEvent(hwnd, 'up', vk, upFlags);
	if (alt) k.injectKeyEvent(hwnd, 'up', 0x12, 0xe0000001);
	if (shift) k.injectKeyEvent(hwnd, 'up', 0x10, 0xc0000001);
	if (ctrl) k.injectKeyEvent(hwnd, 'up', 0x11, 0xc0000001);
	return true;
}

export function attachStudioWindowListeners(
	targetWindow: StudioWindowLike,
	dispatch: (method: '__vibeStudioLaunchPlace' | 'vibestudio:drop-place' | 'vibestudio:shortcut', args: unknown[]) => void,
): () => void {
	const onDropPlace = (ev: Event): void => {
		const detail = (ev as CustomEvent<VibeStudioDropPlaceDetail | undefined>).detail;
		if (detail) dispatch('vibestudio:drop-place', [detail]);
	};
	const onShortcut = (ev: Event): void => {
		const detail = (ev as CustomEvent<VibeStudioShortcutDetail | undefined>).detail;
		if (detail) dispatch('vibestudio:shortcut', [detail]);
	};

	targetWindow.addEventListener?.('vibestudio:drop-place', onDropPlace);
	targetWindow.addEventListener?.('vibestudio:shortcut', onShortcut);

	// Consume window.__vibeStudioLaunchPlace if /studio populated it before boot.
	if (targetWindow.__vibeStudioLaunchPlace?.placeId) {
		dispatch('__vibeStudioLaunchPlace', [targetWindow.__vibeStudioLaunchPlace]);
	}
	if (typeof targetWindow.__vibeStudioOpenPlace !== 'function') {
		targetWindow.__vibeStudioOpenPlace = (placeId: string): void => {
			dispatch('__vibeStudioLaunchPlace', [
				{
					placeId,
					title: targetWindow.__vibeStudioLaunchPlace?.title ?? '',
				},
			]);
		};
	}
	if (targetWindow.__vibeStudioDroppedPlace) {
		dispatch('vibestudio:drop-place', [targetWindow.__vibeStudioDroppedPlace]);
	}

	return () => {
		targetWindow.removeEventListener?.('vibestudio:drop-place', onDropPlace);
		targetWindow.removeEventListener?.('vibestudio:shortcut', onShortcut);
	};
}

function postFramebufferIfChanged(hwnd: number, width: number, height: number, rgba: Uint8ClampedArray): void {
	if (width <= 0 || height <= 0 || rgba.length === 0) return;
	const hash = computeFramebufferHash(rgba, width, height);
	if (lastFramebufferHashes.get(hwnd) === hash) {
		return;
	}
	const copy = new Uint8ClampedArray(rgba);
	normalizeOpaqueRgbaInPlace(copy);
	const normHash = computeFramebufferHash(copy, width, height);
	if (lastFramebufferHashes.get(hwnd) === normHash) {
		return;
	}
	lastFramebufferHashes.set(hwnd, normHash);
	post({ type: 'framebuffer', hwnd, width, height, rgba: copy.buffer }, [copy.buffer]);
}

function enqueueCoalescedEarly(msg: HleSessionHostInput): void {
	if (msg.type === 'mouse-event' && msg.kind === 'move' && early.length > 0) {
		const prev = early[early.length - 1];
		if (prev.type === 'mouse-event' && prev.kind === 'move' && prev.hwnd === msg.hwnd) {
			early[early.length - 1] = msg;
			return;
		}
	} else if (msg.type === 'resize-window' && early.length > 0) {
		const prev = early[early.length - 1];
		if (prev.type === 'resize-window' && prev.hwnd === msg.hwnd) {
			early[early.length - 1] = msg;
			return;
		}
	}
	early.push(msg);
}

function post(msg: HleSessionToPage, transfer?: Transferable[]): void {
	scope.postMessage?.(msg, transfer);
}

function applyHostInput(k: X86HleKernel, msg: HleSessionHostInput): void {
	switch (msg.type) {
		case 'win32-patch': {
			const gw = k.win32.getWindow(msg.hwnd);
			if (gw) Object.assign(gw, msg.fields);
			return;
		}
		case 'win32-call': {
			if (msg.method === '__webview2Event') {
				wv2Bridge.handleHostEvent(msg.args);
				return;
			}
			if (msg.method === '__vibeStudioLaunchPlace') {
				handleStudioLaunchPlace(msg.args, post);
				return;
			}
			if (msg.method === 'vibestudio:drop-place') {
				void handleStudioDropPlace(msg.args[0], {
					kernel: k,
					bridge: robloxStudioBridge,
					postFn: post,
				});
				return;
			}
			if (msg.method === 'vibestudio:shortcut') {
				handleStudioShortcut(msg.args[0], k);
				return;
			}
			if (msg.method === '__robloxAuthCallback') {
				dispatchWorkerRobloxAuthCallback(k, String(msg.args[0] ?? ''), post);
				return;
			}
			if (robloxStudioBridge?.handleCall(msg.method, msg.args)) {
				return;
			}
			const fn = (k.win32 as unknown as Record<string, (...a: unknown[]) => unknown>)[msg.method];
			if (typeof fn === 'function') void fn.apply(k.win32, msg.args);
			return;
		}
		case 'menu-open':
			void k.win32.handleMenuOpen(msg.hwnd, msg.hmenu, msg.subMenu, msg.index);
			return;
		case 'mouse-event':
			k.injectMouseEvent(msg.hwnd, msg.kind, msg.x, msg.y, msg.buttons);
			return;
		case 'key-event':
			k.injectKeyEvent(msg.hwnd, msg.kind, msg.keyCode, msg.lParam ?? 0);
			return;
		case 'command':
			k.injectCommand(msg.hwnd, msg.id, msg.notifyCode ?? 0, msg.controlHwnd ?? 0);
			return;
		case 'close-window':
			k.injectClose(msg.hwnd);
			return;
		case 'tab-select':
			void k.injectTabSelect(msg.hwnd, msg.index);
			return;
		case 'resize-window':
			lastFramebufferHashes.delete(msg.hwnd);
			void k.resizeWindow(msg.hwnd, msg.width, msg.height);
			return;
		case 'timer':
			if (msg.hwnd !== undefined) k.injectTimer(msg.hwnd, msg.timerId ?? 1, msg.nowMs ?? Date.now());
			else k.tickTimers(msg.nowMs ?? Date.now());
			return;
		default:
			return;
	}
}

async function boot(init: HleSessionInitExtended): Promise<void> {
	const t0 = performance.now();
	const osWasmReady = ensureOsWasmModulesInitialized();
	const nk = new NtKernel(remoteFs('kernel'), init.prefix);
	await nk.init();
	// the profile's registry hives, as the page's prefix manager loaded them
	for (const h of init.hives) {
		try {
			mountAnyHiveLazy(nk.registry, h.mountPoint, new Uint8Array(h.bytes));
		} catch {
			// a damaged hive leaves its keys unset, as on the page
		}
	}
	await osWasmReady;
	processes = init.processes;
	if (/^robloxstudiobeta\.exe$/i.test(init.exeName)) {
		robloxStudioBridge?.dispose();
		robloxStudioBridge = createWorkerRobloxStudioBridge();
		disposeTestModeListener?.();
		disposeTestModeListener = onRobloxTestModeLaunch((event) => {
			post({ type: 'roblox-test-mode-launch', event } as unknown as HleSessionToPage);
		});
	}
	const exeByteLength = init.bootExeByteLength ?? init.files[init.exeName]?.byteLength ?? 0;
	const bootConfig = getInteractiveBootConfig(exeByteLength);
	const streamOpener = defaultWinNetStreamOpener();
	const k = new X86HleKernel({
		kernel: nk,
		commandLine: init.commandLine,
		pid: init.pid,
		compatProfile: init.compatProfile,
		jitTiering: bootConfig.jitTiering,
		memoryMb: init.memoryMb,
		maxMemoryMb: init.maxMemoryMb,
		...(init.env ? { env: init.env } : {}),
		resolveDllBytes: init.resolvesDlls ? (name) => rpc<Uint8Array | null>('resolve-dll', [name]) : undefined,
		systemProvider,
		webView2HostAdapter: wv2Bridge.adapter,
		netTransport: {
			...createFetchWinNetTransport(remoteFetch as Parameters<typeof createFetchWinNetTransport>[0]),
			...(streamOpener ? { openStream: streamOpener } : {}),
		},
		callbacks: {
			onStderr: (text) => post({ type: 'stderr', text }),
			onShutdown: (flags) => post({ type: 'shutdown', flags }),
			onWindowTreeUpdate: (tree) => post({ type: 'window-tree', tree }),
			onFramebufferUpdate: (hwnd, width, height, rgba) => {
				postFramebufferIfChanged(hwnd, width, height, rgba);
			},
			onMessageBox: async (event) => dispatchWorkerMessageBox(event, rpc, post),
			onOpenHelp: (req) => post({ type: 'open-help', req }),
			onFileDialog: (req) => guardedFilePickerRpc<string>('file-dialog', req, rpc),
			onFontDialog: (req) => rpc('font-dialog', [req]),
			onColorDialog: (req) => rpc<number | null>('color-dialog', [req]),
			onShellExecute: (req) => rpc<boolean>('shell-execute', [req]),
			onRunFileDialog: (req) => rpc<string | null>('run-dialog', [req]),
			onBrowseFolder: (req) => guardedFilePickerRpc<string>('browse-folder', req, rpc),
			onAudioPcm: (packet) => {
				const copy = packet.pcm.slice(0);
				post({ type: 'audio', sampleRate: packet.sampleRate, channels: packet.channels, format: packet.format, pcm: copy }, [copy]);
			},
			onExit: (exitCode, reason) => post({ type: 'guest-exit', exitCode, reason }),
		},
	});
	let restoredFromSnapshot = false;
	if (init.hleSnapshot) {
		await restoreX86HleSnapshotAsync(k, init.hleSnapshot, {
			queueActivation: true,
			emitCallbacks: false,
			budgetMs: 50,
			onProgress: (p) => {
				post({
					type: 'boot-progress',
					phase: p.phase,
					done: p.done,
					total: p.total,
				} as unknown as HleSessionToPage);
			},
		});
		restoredFromSnapshot = true;
		if (init.exeName.toLowerCase() === 'robloxstudiobeta.exe') {
			enableStudioDefaultDockLayoutFlags(k.mem);
			enableStudioLocalCoreScriptsFlag(k.mem);
			startRobloxStudioAotBind(k, init.aotIndexUrl ?? ROBLOX_STUDIO_AOT_INDEX_URL);
		}
	} else {
		const files: Record<string, Uint8Array> = {};
		for (const [name, buf] of Object.entries(init.files)) files[name] = new Uint8Array(buf);
		await k.loadBundle({ exeName: init.exeName, files, args: init.args, cwd: init.cwd });
		if (init.snapshot && !k.is64Bit) {
			try {
				restoreAppSnapshot(k, init.snapshot);
				restoredFromSnapshot = true;
			} catch {
				// a snapshot that does not fit this image falls back to a cold start
			}
		}
	}
	hle = k;
	post({
		type: 'loaded',
		subsystem: init.hleSnapshot ? 2 : (k.loadedImage?.info.subsystem ?? 2),
		is64Bit: k.is64Bit,
		restoredFromSnapshot,
		loadMs: performance.now() - t0,
	});
	post({ type: 'window-tree', tree: k.getWindowTreeSnapshot() });
	for (const w of k.win32.getAllWindows()) {
		if (w.framebuffer && w.width > 0 && w.height > 0) {
			postFramebufferIfChanged(w.hwnd, w.width, w.height, w.framebuffer);
		}
	}
	for (const msg of early.splice(0)) applyHostInput(k, msg);
	if (typeof window !== 'undefined') {
		disposeStudioWindowListeners?.();
		disposeStudioWindowListeners = attachStudioWindowListeners(
			window as unknown as StudioWindowLike,
			(method, args) => {
				const hostMsg: HleSessionHostInput = {
					type: 'win32-call',
					method,
					args: args as Array<number | string | boolean>,
				};
				if (hle) applyHostInput(hle, hostMsg);
				else enqueueCoalescedEarly(hostMsg);
			},
		);
	}
	if (pendingLaunchPlace) {
		post({
			type: 'studio-launch-place',
			placeId: pendingLaunchPlace.placeId,
			title: pendingLaunchPlace.title,
		} as unknown as HleSessionToPage);
	}
	loop = k.stepLoop({
		maxInstructionsPerFrame: bootConfig.maxInstructionsPerFrame,
		maxWallMs: init.maxWallMs || bootConfig.maxWallMs,
		bootMaxInstructionsPerFrame: bootConfig.bootMaxInstructionsPerFrame,
		bootMaxWallMs: bootConfig.bootMaxWallMs,
		frameIntervalMs: bootConfig.frameIntervalMs,
		onExit: (res) => {
			post({ type: 'loop-exit', result: { exitCode: res.exitCode, instructions: res.instructions, stdout: res.stdout, stderr: res.stderr } });
		},
		onError: (err) => post({ type: 'error', message: err instanceof Error ? err.stack ?? err.message : String(err), stage: 'run' }),
	});
}

scope.onmessage = (ev) => {
	const msg = ev.data;
	switch (msg.type) {
		case 'init':
			boot(msg).catch((err) => post({ type: 'error', message: err instanceof Error ? err.stack ?? err.message : String(err), stage: 'boot' }));
			return;
		case 'rpc-result': {
			const p = pendingRpc.get(msg.id);
			if (!p) return;
			pendingRpc.delete(msg.id);
			if (msg.ok) p.resolve(msg.value);
			else p.reject(new Error(msg.error ?? 'request failed on the page'));
			return;
		}
		case 'host':
			if (hle) applyHostInput(hle, msg.msg);
			else enqueueCoalescedEarly(msg.msg);
			return;
		case 'resize-primary': {
			lastFramebufferHashes.clear();
			const done = () => post({ type: 'resize-done', id: msg.id });
			if (!hle) {
				done();
				return;
			}
			hle.resizePrimaryWindow(msg.width, msg.height).then(done, done);
			return;
		}
		case 'processes':
			processes = msg.list;
			return;
		case 'stop':
			loop?.stop();
			loop = null;
			hle = null;
			disposeStudioWindowListeners?.();
			disposeStudioWindowListeners = null;
			disposeTestModeListener?.();
			disposeTestModeListener = null;
			pendingLaunchPlace = null;
			robloxStudioBridge?.dispose();
			robloxStudioBridge = null;
			wv2Bridge.reset();
			lastFramebufferHashes.clear();
			early.length = 0;
			for (const p of pendingRpc.values()) p.reject(new Error('session stopped'));
			pendingRpc.clear();
			return;
	}
};
