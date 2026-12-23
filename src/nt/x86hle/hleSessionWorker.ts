// Worker entry for one Win32 HLE session: the NtKernel, the x86 CPU, both JITs, the AOT
// modules, the Win32 subsystem and GDI all run here, so every Win32 program gets its own
// core and a busy or hung program never stalls the desktop. The page
// (src/dom/win32SessionWorker.ts) keeps the DOM, serves the file systems and dialogs,
// and paints the window trees and framebuffers this worker posts.

import { NtKernel } from '../ntoskrnl';
import { mountAnyHiveLazy } from '../cregParser';
import type { NtFsLike, NtFsStat } from '../types';
import { restoreAppSnapshot } from './appSnapshot';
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

const scope = self as unknown as {
	postMessage(msg: HleSessionToPage, transfer?: Transferable[]): void;
	onmessage: ((ev: MessageEvent<HleSessionToWorker>) => void) | null;
};

let nextRpcId = 1;
const pendingRpc = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function rpc<T>(op: HleSessionRpcOp, args: unknown[], transfer: Transferable[] = []): Promise<T> {
	const id = nextRpcId++;
	return new Promise<T>((resolve, reject) => {
		pendingRpc.set(id, { resolve: resolve as (v: unknown) => void, reject });
		scope.postMessage({ type: 'rpc', id, op, args }, transfer);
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
		scope.postMessage({ type: 'terminate-process', pid });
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
		scope.postMessage({ type: 'webview2', ...payload } as unknown as HleSessionToPage);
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
		fetchImpl: remoteFetch as Parameters<typeof RobloxViewportBridge>[0] extends { fetchImpl?: infer F } ? F : never,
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
	scope.postMessage(msg, transfer);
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

async function boot(init: HleSessionInit): Promise<void> {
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
	}
	const exeByteLength = init.files[init.exeName]?.byteLength ?? 0;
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
			onMessageBox: (event) => {
				post({ type: 'message-box', event });
				return 1;
			},
			onOpenHelp: (req) => post({ type: 'open-help', req }),
			onFileDialog: (req) => rpc<string | null>('file-dialog', [req]),
			onFontDialog: (req) => rpc('font-dialog', [req]),
			onColorDialog: (req) => rpc<number | null>('color-dialog', [req]),
			onShellExecute: (req) => rpc<boolean>('shell-execute', [req]),
			onRunFileDialog: (req) => rpc<string | null>('run-dialog', [req]),
			onBrowseFolder: (req) => rpc<string | null>('browse-folder', [req]),
			onAudioPcm: (packet) => {
				const copy = packet.pcm.slice(0);
				post({ type: 'audio', sampleRate: packet.sampleRate, channels: packet.channels, format: packet.format, pcm: copy }, [copy]);
			},
			onExit: (exitCode, reason) => post({ type: 'guest-exit', exitCode, reason }),
		},
	});
	const files: Record<string, Uint8Array> = {};
	for (const [name, buf] of Object.entries(init.files)) files[name] = new Uint8Array(buf);
	await k.loadBundle({ exeName: init.exeName, files, args: init.args, cwd: init.cwd });
	let restoredFromSnapshot = false;
	if (init.snapshot && !k.is64Bit) {
		try {
			restoreAppSnapshot(k, init.snapshot);
			restoredFromSnapshot = true;
		} catch {
			// a snapshot that does not fit this image falls back to a cold start
		}
	}
	hle = k;
	post({
		type: 'loaded',
		subsystem: k.loadedImage?.info.subsystem ?? 2,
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
