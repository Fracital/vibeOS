// Electron-compatible BrowserWindow and WebContents backed by vibeOS DesktopAPI.
import type { DesktopAPI, DesktopWindow, WindowSpec } from '../dom/types';
import type { AsarArchive } from './asar';
import {
	emitDefaultIpcToRenderer,
	ipcMain as defaultIpcMain,
	ipcRenderer as defaultIpcRenderer,
	type IpcBus,
	type IpcMain,
	type IpcRendererListener,
} from './ipc';
import { BufferShim, EventEmitterShim } from './nodeShims';
import { wispFetch } from './wispNet';
import { installCustomContextMenuGuard } from '../dom/vibebox/electronWindowsBridge';
import { installIdeWebviewBridge } from './ideWebviewProxy';

export type ElectronProtocolResolver = (url: string) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;

export interface WebPreferences {
	preload?: string;
	nodeIntegration?: boolean;
	contextIsolation?: boolean;
	sandbox?: boolean;
	session?: ElectronSessionLike;
	partition?: string;
	spellcheck?: boolean;
	devTools?: boolean;
	backgroundThrottling?: boolean;
	webviewTag?: boolean;
	additionalArguments?: string[];
	enableWebSQL?: boolean;
	v8CacheOptions?: string;
}

export interface ElectronSessionLike {
	webRequest: {
		onBeforeSendHeaders(filterOrListener: unknown, listener?: unknown): void;
		onHeadersReceived(filterOrListener: unknown, listener?: unknown): void;
		onBeforeRequest(filterOrListener: unknown, listener?: unknown): void;
	};
	setPermissionRequestHandler(handler: unknown): void;
	setPermissionCheckHandler(handler: unknown): void;
	setDisplayMediaRequestHandler(handler: unknown): void;
	setSpellCheckerLanguages(languages: string[]): void;
	setUserAgent(userAgent: string): void;
	getUserAgent(): string;
	clearCache(): Promise<void>;
	cookies: {
		get(filter?: unknown): Promise<unknown[]>;
		set(details: unknown): Promise<void>;
		remove(url: string, name: string): Promise<void>;
	};
	protocol: {
		handle(scheme: string, handler: unknown): void;
		unhandle(scheme: string): void;
		isProtocolHandled?(scheme: string): boolean;
		registerSchemesAsPrivileged?(customSchemes: unknown[]): void;
		registerFileProtocol(scheme: string, handler: unknown): boolean | void;
		registerStringProtocol(scheme: string, handler: unknown): boolean | void;
		registerStreamProtocol?(scheme: string, handler: unknown): boolean | void;
		registerHttpProtocol?(scheme: string, handler: unknown): boolean | void;
		registerBufferProtocol?(scheme: string, handler: unknown): boolean | void;
		unregisterProtocol?(scheme: string): boolean | void;
		isProtocolRegistered?(scheme: string): boolean;
		interceptFileProtocol?(scheme: string, handler: unknown): boolean;
		interceptBufferProtocol?(scheme: string, handler: unknown): boolean;
		interceptHttpProtocol?(scheme: string, handler: unknown): boolean;
		interceptStringProtocol?(scheme: string, handler: unknown): boolean;
		interceptStreamProtocol?(scheme: string, handler: unknown): boolean;
		uninterceptProtocol?(scheme: string): boolean;
		isProtocolIntercepted?(scheme: string): boolean;
	};
}

export interface BrowserWindowBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface BrowserWindowOptions {
	title?: string;
	width?: number;
	height?: number;
	x?: number;
	y?: number;
	center?: boolean;
	minWidth?: number;
	minHeight?: number;
	maxWidth?: number;
	maxHeight?: number;
	icon?: string | { toDataURL?(): string };
	appId?: string;
	appName?: string;
	backgroundColor?: string;
	resizable?: boolean;
	minimizable?: boolean;
	maximizable?: boolean;
	closable?: boolean;
	alwaysOnTop?: boolean;
	fullscreen?: boolean;
	skipTaskbar?: boolean;
	opacity?: number;
	show?: boolean;
	frame?: boolean;
	titleBarStyle?: 'default' | 'hidden' | 'hiddenInset' | 'customButtonsOnHover';
	titleBarOverlay?: boolean | Record<string, unknown>;
	transparent?: boolean;
	autoHideMenuBar?: boolean;
	webPreferences?: WebPreferences;
	api?: DesktopAPI;
	ipcBus?: IpcBus;
	asar?: AsarArchive;
	appPath?: string;
	defaultIcon?: string;
	session?: ElectronSessionLike;
	protocolResolver?: ElectronProtocolResolver | null;
	resolveSchemeToIframeUrl?: (url: string) => string | null;
	sendSync?: (channel: string, ...args: unknown[]) => unknown;
	clipboard?: unknown;
	shell?: unknown;
	getApplicationMenu?: () => unknown;
	win32Hwnd?: number;
}

export type BrowserWindowEvent =
	| 'closed'
	| 'close'
	| 'focus'
	| 'blur'
	| 'show'
	| 'hide'
	| 'ready-to-show'
	| 'maximize'
	| 'unmaximize'
	| 'minimize'
	| 'restore'
	| 'resize'
	| 'move'
	| 'page-title-updated'
	| 'enter-full-screen'
	| 'leave-full-screen'
	| (string & {});

export type BrowserWindowRenderFn = (container: HTMLElement, win: DesktopWindow) => void | (() => void);

export interface WebContents extends EventEmitterShim {
	readonly id: number;
	readonly session: ElectronSessionLike;
	readonly mainFrame: { url: string; origin: string };
	audioMuted: boolean;
	loadURL(url: string, options?: unknown): Promise<void>;
	loadFile(filePath: string, options?: unknown): Promise<void>;
	send(channel: string, ...args: unknown[]): void;
	postMessage(channel: string, message: unknown, transfer?: unknown[]): void;
	executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
	insertCSS(css: string): Promise<string>;
	setWindowOpenHandler(handler: (details: { url: string }) => { action: 'allow' | 'deny' }): void;
	setUserAgent(userAgent: string): void;
	getUserAgent(): string;
	getURL(): string;
	getTitle(): string;
	openDevTools(options?: unknown): void;
	closeDevTools(): void;
	isDevToolsOpened(): boolean;
	isDestroyed(): boolean;
	setZoomFactor(factor: number): void;
	getZoomFactor(): number;
	setVisualZoomLevelLimits(minimumLevel: number, maximumLevel: number): Promise<void>;
	setAudioMuted(muted: boolean): void;
	isAudioMuted(): boolean;
	setWebRTCIPHandlingPolicy(policy: string): void;
	reload(): void;
	reloadIgnoringCache(): void;
	stop(): void;
	focus(): void;
	getOSProcessId(): number;
	getProcessId(): number;
	isOffscreen(): boolean;
	isLoading(): boolean;
	isCrashed(): boolean;
	isFocused(): boolean;
	setBackgroundThrottling(allowed: boolean): void;
	setZoomLevel(level: number): void;
	getZoomLevel(): number;
	ipc: IpcMain;
}

let defaultDesktopAPI: DesktopAPI | null = null;
let nextWindowId = 1;
const activeWindows = new Set<BrowserWindow>();

function createFallbackSession(): ElectronSessionLike {
	let userAgent =
		typeof navigator !== 'undefined' && navigator.userAgent
			? navigator.userAgent
			: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36';
	return {
		webRequest: {
			onBeforeSendHeaders: () => undefined,
			onHeadersReceived: () => undefined,
			onBeforeRequest: () => undefined,
		},
		setPermissionRequestHandler: () => undefined,
		setPermissionCheckHandler: () => undefined,
		setDisplayMediaRequestHandler: () => undefined,
		setSpellCheckerLanguages: () => undefined,
		setUserAgent: (ua: string) => {
			userAgent = ua;
		},
		getUserAgent: () => userAgent,
		clearCache: async () => undefined,
		cookies: {
			get: async () => [],
			set: async () => undefined,
			remove: async () => undefined,
		},
		protocol: {
			handle: () => undefined,
			registerFileProtocol: () => undefined,
			registerStringProtocol: () => undefined,
			unhandle: () => undefined,
		},
	};
}

function resolveIconOption(
	icon: string | { toDataURL?(): string } | undefined,
	fallback?: string,
	asar?: AsarArchive | null
): string | undefined {
	if (!icon) return fallback;
	if (typeof icon === 'string') {
		if (/^(https?:\/\/|data:|blob:|\/tango\/|\/stomp-bookmarks\/|\/electron-apps\/)/i.test(icon)) {
			return icon;
		}
		if (asar) {
			const asarMarker = '.asar/';
			const idx = icon.indexOf(asarMarker);
			const rel = idx >= 0 ? icon.slice(idx + asarMarker.length) : icon.replace(/^\/+/, '');
			if (rel && asar.exists(rel)) {
				const bytes = asar.readFile(rel);
				const mime = guessMimeType(rel);
				return `data:${mime};base64,${BufferShim.from(bytes).toString('base64')}`;
			}
		}
		return fallback;
	}
	if (typeof icon.toDataURL === 'function') {
		const url = icon.toDataURL();
		if (url && url !== 'data:,') return url;
	}
	return fallback;
}

function normalizePosixPath(p: string): string {
	const cleaned = p.replace(/\\/g, '/');
	const isAbs = cleaned.startsWith('/');
	const parts: string[] = [];
	for (const seg of cleaned.split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return (isAbs ? '/' : '') + parts.join('/');
}

function dirnamePosix(p: string): string {
	const norm = normalizePosixPath(p);
	const idx = norm.lastIndexOf('/');
	return idx <= 0 ? '' : norm.slice(0, idx);
}

function guessMimeType(pathOrUrl: string): string {
	const clean = pathOrUrl.split('?')[0].split('#')[0].toLowerCase();
	if (clean.endsWith('.webp')) return 'image/webp';
	if (clean.endsWith('.png')) return 'image/png';
	if (clean.endsWith('.ico')) return 'image/x-icon';
	if (clean.endsWith('.svg')) return 'image/svg+xml';
	if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
	if (clean.endsWith('.gif')) return 'image/gif';
	if (clean.endsWith('.css')) return 'text/css';
	if (clean.endsWith('.js') || clean.endsWith('.mjs') || clean.endsWith('.cjs')) return 'application/javascript';
	if (clean.endsWith('.html') || clean.endsWith('.htm')) return 'text/html';
	if (clean.endsWith('.json')) return 'application/json';
	if (clean.endsWith('.woff2')) return 'font/woff2';
	if (clean.endsWith('.woff')) return 'font/woff';
	if (clean.endsWith('.ttf')) return 'font/ttf';
	return 'application/octet-stream';
}

function resolveFallbackCustomSchemeInAsar(
	rawUrl: string,
	asar: AsarArchive,
	appPath?: string | null
): { bytes: Uint8Array; mimeType: string } | null {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}
	const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
	const host = parsed.hostname.replace(/^\/+|\/+$/g, '');
	const decodedPath = decodeURIComponent(parsed.pathname);
	const pathname = decodedPath.replace(/^\/+/, '');
	const candidates: string[] = [];

	if (scheme === 'vscode-file') {
		if (appPath && decodedPath.startsWith(`${appPath}/`)) {
			candidates.push(decodedPath.slice(appPath.length + 1));
		}
		if (pathname) {
			candidates.push(pathname);
			const outIdx = pathname.indexOf('out/');
			if (outIdx !== -1) {
				candidates.push(pathname.slice(outIdx));
			}
		}
	}

	if (host && pathname) {
		candidates.push(`${host}/${pathname}`);
		candidates.push(`static/${host}/${pathname}`);
	}
	if (pathname) {
		candidates.push(`static/${pathname}`);
		candidates.push(pathname);
	}
	if (host === 'assets' && pathname) {
		candidates.push(`static/${pathname}.webp`);
		candidates.push(`static/${pathname}.png`);
		candidates.push(`static/${pathname}.ico`);
		candidates.push(`static/${pathname}.svg`);
		candidates.push(`static/tray/${pathname}.png`);
	}

	for (const cand of candidates) {
		const norm = normalizePosixPath(cand).replace(/^\/+/, '');
		if (norm && asar.exists(norm) && asar.stat(norm).isFile()) {
			return {
				bytes: asar.readFile(norm),
				mimeType: guessMimeType(norm),
			};
		}
	}
	return null;
}

function inlineAsarHtmlAssets(html: string, relHtmlPath: string, asar: AsarArchive): string {
	const baseDir = dirnamePosix(relHtmlPath);
	const resolveRel = (href: string): string | null => {
		if (!href || /^(https?:|data:|blob:|javascript:|#|[a-z][a-z0-9+.-]*:)/i.test(href)) return null;
		const clean = href.split('?')[0].split('#')[0];
		const joined = clean.startsWith('/') ? clean.slice(1) : baseDir ? `${baseDir}/${clean}` : clean;
		return normalizePosixPath(joined).replace(/^\/+/, '');
	};

	let out = html.replace(
		/<link\s+[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi,
		(match, href: string) => {
			const target = resolveRel(href);
			if (!target || !asar.exists(target)) return match;
			try {
				return `<style>${asar.readText(target)}</style>`;
			} catch {
				return match;
			}
		}
	);

	out = out.replace(/<script\s+[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi, (match, src: string) => {
		const target = resolveRel(src);
		if (!target || !asar.exists(target)) return match;
		try {
			return `<script>${asar.readText(target)}</script>`;
		} catch {
			return match;
		}
	});

	return out;
}

const STANDARD_URL_SCHEMES = new Set(['http', 'https', 'data', 'blob', 'javascript', 'mailto', 'about', 'file']);

export async function resolveAsarHtmlAssets(
	html: string,
	relHtmlPath: string,
	asar: AsarArchive,
	protocolResolver?: ElectronProtocolResolver | null
): Promise<string> {
	let out = inlineAsarHtmlAssets(html, relHtmlPath, asar);

	const attrPattern = /\b(src|href)=(["'])([a-z][a-z0-9+.-]*:\/\/[^"']+)\2/gi;
	const matches: Array<{ full: string; attr: string; quote: string; url: string }> = [];
	let m: RegExpExecArray | null;
	while ((m = attrPattern.exec(out)) !== null) {
		const scheme = m[3].slice(0, m[3].indexOf(':')).toLowerCase();
		if (STANDARD_URL_SCHEMES.has(scheme)) continue;
		matches.push({ full: m[0], attr: m[1], quote: m[2], url: m[3] });
	}
	if (matches.length === 0) return out;

	const replacements = new Map<string, string>();
	for (const entry of matches) {
		if (replacements.has(entry.url)) continue;
		let resolved: { bytes: Uint8Array; mimeType: string } | null = null;
		if (protocolResolver) {
			try {
				resolved = await protocolResolver(entry.url);
			} catch {
				resolved = null;
			}
		}
		if (!resolved) {
			resolved = resolveFallbackCustomSchemeInAsar(entry.url, asar);
		}
		if (resolved) {
			const b64 = BufferShim.from(resolved.bytes).toString('base64');
			replacements.set(entry.url, `data:${resolved.mimeType};base64,${b64}`);
		}
	}

	if (replacements.size === 0) return out;
	out = out.replace(attrPattern, (full, attr: string, quote: string, url: string) => {
		const dataUrl = replacements.get(url);
		return dataUrl ? `${attr}=${quote}${dataUrl}${quote}` : full;
	});

	return out;
}

function toHostIpcArg(arg: unknown): unknown {
	if (arg && typeof arg === 'object' && ArrayBuffer.isView(arg)) {
		if (arg instanceof Uint8Array && arg.constructor === Uint8Array) return arg;
		const src = new Uint8Array(arg.buffer, arg.byteOffset, arg.byteLength);
		const copy = new Uint8Array(src.byteLength);
		copy.set(src);
		return copy;
	}
	return arg;
}

function toFrameIpcArg(arg: unknown, frameWin: Window | null): unknown {
	if (!frameWin) return arg;
	if (arg && typeof arg === 'object' && ArrayBuffer.isView(arg)) {
		const FrameU8 = (frameWin as unknown as { Uint8Array?: typeof Uint8Array }).Uint8Array;
		if (FrameU8) {
			const src = new Uint8Array(arg.buffer, arg.byteOffset, arg.byteLength);
			const copy = new FrameU8(src.byteLength);
			copy.set(src);
			return copy;
		}
	}
	return arg;
}

export class BrowserWindow extends EventEmitterShim {
	public readonly id: number;
	private api: DesktopAPI | null;
	private ipcBus: IpcBus | null;
	private asar: AsarArchive | null;
	private appPath: string | null;
	private protocolResolver: ElectronProtocolResolver | null;
	private resolveSchemeToIframeUrlFn: ((url: string) => string | null) | null;
	private sendSyncFn: ((channel: string, ...args: unknown[]) => unknown) | null;
	private clipboardRef: unknown;
	private shellRef: unknown;
	private getApplicationMenuFn: (() => unknown) | null;
	private altMenuBarEl: HTMLDivElement | null = null;
	private altMenuDropdownEl: HTMLDivElement | null = null;
	private altMenuDismissCleanup: (() => void) | null = null;
	private altKeyHostCleanup: (() => void) | null = null;
	private desktopWindow: DesktopWindow | null = null;
	private desktopWindowKind: 'view' | 'webapp' | null = null;
	private currentViewCleanup: (() => void) | null = null;
	private replacingWindow = false;
	private currentIframe: HTMLIFrameElement | null = null;
	private preloadToken: string | null = null;
	private preloadRendererCleanups: Array<() => void> = [];
	private frameIpcListeners = new Map<string, Set<IpcRendererListener>>();
	private frameIpcSenderRef: unknown = null;
	private frameWinRef: Window | null = null;
	private title: string;
	private bounds: BrowserWindowBounds;
	private minWidth: number | undefined;
	private minHeight: number | undefined;
	private maxWidth: number | undefined;
	private maxHeight: number | undefined;
	private icon: string | undefined;
	private appId: string | undefined;
	private backgroundColor: string | undefined;
	private frame: boolean;
	private titleBarStyle: BrowserWindowOptions['titleBarStyle'];
	private titleBarOverlay: boolean;
	private transparent: boolean;
	private hasExplicitPosition: boolean;
	private shouldCenter: boolean;
	private resizable: boolean;
	private minimizable: boolean;
	private maximizable: boolean;
	private closable: boolean;
	private skipTaskbar: boolean;
	private opacity: number;
	private progressBar = -1;
	private visible: boolean;
	private focused = false;
	private minimized = false;
	private fullScreen = false;
	private alwaysOnTop = false;
	private menuBarVisible = true;
	private autoHideMenuBar = false;
	private currentUrl = '';
	private destroyed = false;
	private zoomFactor = 1;
	private zoomLevel = 0;
	private audioMutedState = false;
	private userAgent: string;
	private disconnectObserver: (() => void) | null = null;
	private stateChangeCleanup: (() => void) | null = null;
	private lastSyncedMaximized = false;
	private currentDragCleanup: (() => void) | null = null;
	private currentContextMenuCleanup: (() => void) | null = null;
	private currentProxyCleanup: (() => void) | null = null;
	private windowMenu: unknown = null;
	private win32Hwnd: number | null = null;
	private windowOpenHandler: ((details: { url: string }) => { action: 'allow' | 'deny' }) | null = null;
	private activeStompViewport: import('../runtime/stompRealmAdapter').StompViewportHandle | null = null;

	public readonly webPreferences: WebPreferences;
	public readonly webContents: WebContents;

	public static setDesktopAPI(api: DesktopAPI): void {
		defaultDesktopAPI = api;
	}

	public static getAllWindows(): BrowserWindow[] {
		return [...activeWindows];
	}

	public static getFocusedWindow(): BrowserWindow | null {
		for (const win of activeWindows) {
			if (win.focused && !win.destroyed) return win;
		}
		return activeWindows.size > 0 ? [...activeWindows][0] : null;
	}

	public static fromWebContents(wc: WebContents): BrowserWindow | null {
		for (const win of activeWindows) {
			if (win.webContents === wc) return win;
		}
		return null;
	}

	public static fromId(id: number): BrowserWindow | null {
		for (const win of activeWindows) {
			if (win.id === id) return win;
		}
		return null;
	}

	public constructor(options: BrowserWindowOptions = {}) {
		super();
		this.id = nextWindowId++;
		this.api = options.api ?? defaultDesktopAPI;
		this.ipcBus = options.ipcBus ?? null;
		this.asar = options.asar ?? null;
		this.appPath = options.appPath ? normalizePosixPath(options.appPath).replace(/\/+$/, '') : null;
		this.protocolResolver = options.protocolResolver ?? null;
		this.resolveSchemeToIframeUrlFn = options.resolveSchemeToIframeUrl ?? null;
		this.sendSyncFn = options.sendSync ?? null;
		this.clipboardRef = options.clipboard ?? null;
		this.shellRef = options.shell ?? null;
		this.getApplicationMenuFn = options.getApplicationMenu ?? null;
		this.win32Hwnd =
			typeof options.win32Hwnd === 'number' && Number.isFinite(options.win32Hwnd) && options.win32Hwnd > 0
				? options.win32Hwnd >>> 0
				: null;
		this.frame = options.frame !== false;
		this.titleBarStyle = options.titleBarStyle ?? 'default';
		this.titleBarOverlay = Boolean(options.titleBarOverlay);
		this.transparent = Boolean(options.transparent);
		this.hasExplicitPosition = options.x !== undefined || options.y !== undefined;
		this.shouldCenter = options.center === true || !this.hasExplicitPosition;
		const derivedAppName =
			options.appName ??
			(options.appId ? options.appId.charAt(0).toUpperCase() + options.appId.slice(1) : '');
		this.title = options.title ?? (this.isFrameless() ? '' : derivedAppName);
		this.bounds = {
			x: options.x ?? 80,
			y: options.y ?? 48,
			width: options.width ?? 960,
			height: options.height ?? 640,
		};
		this.minWidth = options.minWidth;
		this.minHeight = options.minHeight;
		this.maxWidth = options.maxWidth;
		this.maxHeight = options.maxHeight;
		this.icon = resolveIconOption(options.icon, options.defaultIcon, options.asar);
		this.appId = options.appId;
		this.backgroundColor = options.backgroundColor;
		this.resizable = options.resizable ?? true;
		this.minimizable = options.minimizable ?? true;
		this.maximizable = options.maximizable ?? true;
		this.closable = options.closable ?? true;
		this.alwaysOnTop = Boolean(options.alwaysOnTop);
		this.fullScreen = Boolean(options.fullscreen);
		this.skipTaskbar = Boolean(options.skipTaskbar);
		this.opacity =
			typeof options.opacity === 'number' && Number.isFinite(options.opacity)
				? Math.max(0, Math.min(1, options.opacity))
				: 1;
		this.visible = options.show !== false;
		this.autoHideMenuBar = options.autoHideMenuBar ?? false;
		this.webPreferences = {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			...options.webPreferences,
		};

		const session = options.webPreferences?.session ?? options.session ?? createFallbackSession();
		this.userAgent = session.getUserAgent();

		const wcEmitter = new EventEmitterShim();
		const self = this;
		const wc = Object.assign(wcEmitter, {
			id: this.id,
			session,
			get mainFrame() {
				let origin = '';
				try {
					origin = self.currentUrl ? new URL(self.currentUrl).origin : '';
				} catch {
					origin = '';
				}
				return { url: self.currentUrl, origin };
			},
			get audioMuted(): boolean {
				return self.audioMutedState;
			},
			set audioMuted(muted: boolean) {
				self.audioMutedState = Boolean(muted);
			},
			loadURL: (url: string, opts?: unknown) => self.loadURL(url, opts),
			loadFile: (filePath: string, opts?: unknown) => self.loadFile(filePath, opts),
			send: (channel: string, ...args: unknown[]): void => {
				if (self.destroyed) return;
				wcEmitter.emit(channel, ...args);
				const deliverToFrame = (): boolean => {
					const localSet = self.frameIpcListeners.get(channel);
					if (localSet && localSet.size > 0) {
						const frameArgs = args.map((a) => toFrameIpcArg(a, self.frameWinRef));
						const event = {
							sender: (self.frameIpcSenderRef ?? (self.ipcBus ? self.ipcBus.ipcRenderer : defaultIpcRenderer)) as never,
						};
						for (const listener of [...localSet]) {
							listener(event, ...frameArgs);
						}
						return true;
					}
					return false;
				};
				if (deliverToFrame()) return;
				if (self.frameWinRef) {
					// Defer once in case the renderer registers ipcRenderer.on(channel) right after send().
					queueMicrotask(() => {
						if (self.destroyed) return;
						if (deliverToFrame()) return;
						if (self.ipcBus) {
							self.ipcBus.emitToRenderer(channel, ...args);
						} else {
							emitDefaultIpcToRenderer(channel, ...args);
						}
					});
					return;
				}
				if (self.ipcBus) {
					self.ipcBus.emitToRenderer(channel, ...args);
				} else {
					emitDefaultIpcToRenderer(channel, ...args);
				}
			},
			postMessage: (channel: string, message: unknown, transfer?: unknown[]): void => {
				if (self.destroyed) return;
				const rawPorts = Array.isArray(transfer) ? transfer : [];
				const bridgedPorts = rawPorts.map((port) => {
					if (typeof MessageChannel === 'undefined' || !port || typeof port !== 'object') {
						return port;
					}
					if (typeof MessagePort !== 'undefined' && port instanceof MessagePort) {
						return port;
					}
					const mainPort = port as {
						on?: (ev: string, fn: (e: { data: unknown }) => void) => void;
						postMessage?: (data: unknown) => void;
						start?: () => void;
						close?: () => void;
					};
					if (typeof mainPort.on === 'function' && typeof mainPort.postMessage === 'function') {
						const MC =
							(self.frameWinRef as unknown as { MessageChannel?: typeof MessageChannel } | null)?.MessageChannel ??
							MessageChannel;
						const mc = new MC();
						mainPort.on('message', (ev: { data: unknown }) => {
							try {
								mc.port1.postMessage(ev.data);
							} catch {
								// Ignore closed port errors.
							}
						});
						mainPort.on('close', () => {
							try {
								mc.port1.close();
							} catch {
								// Ignore close errors.
							}
						});
						mainPort.start?.();
						mc.port1.onmessage = (ev: MessageEvent) => {
							try {
								mainPort.postMessage?.(ev.data);
							} catch {
								// Ignore peer post errors.
							}
						};
						return mc.port2;
					}
					return port;
				});
				wcEmitter.emit(channel, message, bridgedPorts);
				const localSet = self.frameIpcListeners.get(channel);
				if (localSet && localSet.size > 0) {
					const event = {
						sender: (self.frameIpcSenderRef ?? (self.ipcBus ? self.ipcBus.ipcRenderer : defaultIpcRenderer)) as never,
						ports: bridgedPorts,
					};
					for (const listener of [...localSet]) {
						(listener as (ev: unknown, ...a: unknown[]) => void)(event, message);
					}
					return;
				}
				if (self.ipcBus) {
					self.ipcBus.emitToRenderer(channel, message, bridgedPorts);
				} else {
					emitDefaultIpcToRenderer(channel, message, bridgedPorts);
				}
			},
			executeJavaScript: async (code: string): Promise<unknown> => {
				if (self.destroyed) return undefined;
				try {
					const win = self.currentIframe?.contentWindow as (Window & { eval?: (s: string) => unknown }) | null;
					if (win && typeof win.eval === 'function') {
						return win.eval(code);
					}
				} catch {
					// Cross-origin frame: ignore script injection gracefully.
				}
				return undefined;
			},
			insertCSS: async (css: string): Promise<string> => {
				if (self.destroyed) return '';
				try {
					const doc = self.currentIframe?.contentDocument;
					if (doc?.head) {
						const style = doc.createElement('style');
						style.textContent = css;
						doc.head.appendChild(style);
					}
				} catch {
					// Cross-origin frame: ignore style injection gracefully.
				}
				return 'vibeos-css-key';
			},
			setWindowOpenHandler: (handler: (details: { url: string }) => { action: 'allow' | 'deny' }): void => {
				self.windowOpenHandler = handler;
			},
			setUserAgent: (ua: string): void => {
				self.userAgent = ua;
			},
			getUserAgent: (): string => self.userAgent,
			getURL: (): string => self.currentUrl,
			getTitle: (): string => self.title,
			openDevTools: (): void => undefined,
			closeDevTools: (): void => undefined,
			isDevToolsOpened: (): boolean => false,
			isDestroyed: (): boolean => self.destroyed,
			setZoomFactor: (factor: number): void => {
				self.zoomFactor = factor;
			},
			getZoomFactor: (): number => self.zoomFactor,
			setVisualZoomLevelLimits: async (): Promise<void> => undefined,
			setAudioMuted: (muted: boolean): void => {
				self.audioMutedState = Boolean(muted);
			},
			isAudioMuted: (): boolean => self.audioMutedState,
			setWebRTCIPHandlingPolicy: (): void => undefined,
			reload: (): void => {
				if (self.currentUrl) void self.loadURL(self.currentUrl);
			},
			reloadIgnoringCache: (): void => {
				if (self.currentUrl) void self.loadURL(self.currentUrl);
			},
			stop: (): void => undefined,
			focus: (): void => {
				self.focus();
			},
			getOSProcessId: (): number => 1000 + self.id,
			getProcessId: (): number => 1000 + self.id,
			isOffscreen: (): boolean => false,
			isLoading: (): boolean => false,
			isCrashed: (): boolean => false,
			isFocused: (): boolean => self.isFocused(),
			setBackgroundThrottling: (): void => undefined,
			setZoomLevel: (level: number): void => {
				self.zoomLevel = level;
			},
			getZoomLevel: (): number => self.zoomLevel,
			undo: (): void => {
				try {
					self.currentIframe?.contentDocument?.execCommand?.('undo');
				} catch {
					// Ignore cross-origin or unsupported execCommand.
				}
			},
			redo: (): void => {
				try {
					self.currentIframe?.contentDocument?.execCommand?.('redo');
				} catch {
					// Ignore cross-origin or unsupported execCommand.
				}
			},
			cut: (): void => {
				try {
					self.currentIframe?.contentDocument?.execCommand?.('cut');
				} catch {
					// Ignore cross-origin or unsupported execCommand.
				}
			},
			copy: (): void => {
				try {
					self.currentIframe?.contentDocument?.execCommand?.('copy');
				} catch {
					// Ignore cross-origin or unsupported execCommand.
				}
			},
			paste: (): void => {
				const frameDoc = self.currentIframe?.contentDocument;
				const frameWin = self.currentIframe?.contentWindow;
				try {
					if (frameDoc?.execCommand?.('paste')) return;
				} catch {
					// Fall through to async clipboard read.
				}
				const readClipboard = frameWin?.navigator?.clipboard?.readText
					? frameWin.navigator.clipboard.readText.bind(frameWin.navigator.clipboard)
					: navigator?.clipboard?.readText
						? navigator.clipboard.readText.bind(navigator.clipboard)
						: null;
				if (!readClipboard || !frameDoc) return;
				void readClipboard()
					.then((text: string) => {
						if (!text) return;
						const active = frameDoc.activeElement as (HTMLInputElement | HTMLTextAreaElement | HTMLElement | null);
						if (!active) return;
						try {
							if (frameDoc.execCommand?.('insertText', false, text)) return;
						} catch {
							// Fall through to manual insertion.
						}
						if (
							active instanceof HTMLInputElement ||
							active instanceof HTMLTextAreaElement ||
							(typeof (active as HTMLTextAreaElement).selectionStart === 'number' &&
								typeof (active as HTMLTextAreaElement).value === 'string')
						) {
							const el = active as HTMLInputElement | HTMLTextAreaElement;
							const start = el.selectionStart ?? el.value.length;
							const end = el.selectionEnd ?? el.value.length;
							el.value = el.value.slice(0, start) + text + el.value.slice(end);
							el.selectionStart = el.selectionEnd = start + text.length;
							el.dispatchEvent(new Event('input', { bubbles: true }));
						}
					})
					.catch(() => {});
			},
			pasteAndMatchStyle: (): void => {
				(wc as unknown as { paste?: () => void }).paste?.();
			},
			delete: (): void => {
				try {
					self.currentIframe?.contentDocument?.execCommand?.('delete');
				} catch {
					// Ignore cross-origin or unsupported execCommand.
				}
			},
			selectAll: (): void => {
				try {
					self.currentIframe?.contentDocument?.execCommand?.('selectAll');
				} catch {
					// Ignore cross-origin or unsupported execCommand.
				}
			},
			replace: (text: string): void => {
				try {
					self.currentIframe?.contentDocument?.execCommand?.('insertText', false, text);
				} catch {
					// Ignore cross-origin or unsupported execCommand.
				}
			},
			replaceMisspelling: (text: string): void => {
				try {
					self.currentIframe?.contentDocument?.execCommand?.('insertText', false, text);
				} catch {
					// Ignore cross-origin or unsupported execCommand.
				}
			},
			ipc: self.ipcBus ? self.ipcBus.ipcMain : defaultIpcMain,
		}) as WebContents;

		this.webContents = wc;
		activeWindows.add(this);
	}

	private requireApi(): DesktopAPI {
		const resolved = this.api ?? defaultDesktopAPI;
		if (!resolved) {
			throw new Error('BrowserWindow requires a DesktopAPI instance (pass options.api or use createElectronRuntime)');
		}
		this.api = resolved;
		return resolved;
	}

	private isFrameless(): boolean {
		// Apps requesting Electron's Window Controls Overlay (such as VS Code on Linux) expect
		// Chromium to paint native window controls over the titlebar. Use vibeOS's native XFCE
		// titlebar instead so drag, resize, and min/max/close buttons work in every browser.
		if (this.titleBarOverlay) return false;
		return !this.frame || this.titleBarStyle === 'hidden' || this.titleBarStyle === 'hiddenInset';
	}

	private cleanupProxiedWebview(): void {
		if (!this.currentProxyCleanup) return;
		const cleanup = this.currentProxyCleanup;
		this.currentProxyCleanup = null;
		try {
			cleanup();
		} catch {
			// Ignore proxy teardown errors.
		}
	}

	private handleClosed(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.visible = false;
		this.focused = false;
		this.cleanupProxiedWebview();
		this.cleanupPreloadHook();
		if (this.activeStompViewport) {
			try {
				this.activeStompViewport.dispose();
			} catch {
				// Ignore viewport teardown errors during window close.
			}
			this.activeStompViewport = null;
		}
		this.currentDragCleanup?.();
		this.currentDragCleanup = null;
		this.hideAltMenuBar();
		this.altKeyHostCleanup?.();
		this.altKeyHostCleanup = null;
		this.currentContextMenuCleanup?.();
		this.currentContextMenuCleanup = null;
		this.disconnectObserver?.();
		this.disconnectObserver = null;
		this.stateChangeCleanup?.();
		this.stateChangeCleanup = null;
		this.currentViewCleanup = null;
		this.desktopWindow = null;
		this.desktopWindowKind = null;
		this.currentIframe = null;
		activeWindows.delete(this);
		this.webContents.emit('destroyed');
		this.emit('closed');
		this.removeAllListeners();
		this.webContents.removeAllListeners();
	}

	private resolvePreloadAsarPath(preloadSpec: string): string | null {
		if (!this.asar || !preloadSpec) return null;
		const norm = normalizePosixPath(preloadSpec);
		const candidates: string[] = [];
		if (this.appPath && norm.startsWith(`${this.appPath}/`)) {
			candidates.push(norm.slice(this.appPath.length + 1));
		}
		candidates.push(norm.replace(/^\/+/, ''));
		for (const base of candidates) {
			if (!base) continue;
			for (const probe of [base, `${base}.js`, `${base}.cjs`, `${base}/index.js`]) {
				if (this.asar.exists(probe) && this.asar.stat(probe).isFile()) {
					return probe;
				}
			}
		}
		return null;
	}

	private cleanupPreloadHook(): void {
		if (this.preloadToken && typeof window !== 'undefined') {
			const registry = (window as unknown as { __vibeosElectronPreloads?: Record<string, unknown> })
				.__vibeosElectronPreloads;
			if (registry) {
				delete registry[this.preloadToken];
			}
		}
		this.preloadToken = null;
		for (const cleanup of this.preloadRendererCleanups) {
			try {
				cleanup();
			} catch {
				// Ignore listener cleanup errors during teardown.
			}
		}
		this.preloadRendererCleanups = [];
		this.frameIpcListeners.clear();
		this.frameIpcSenderRef = null;
		this.frameWinRef = null;
	}

	private runPreloadInFrame(preloadRel: string, iframeWin: Window): void {
		const asar = this.asar;
		if (!asar || this.destroyed) return;
		this.frameWinRef = iframeWin;
		try {
			const cleanupWebviewBridge = installIdeWebviewBridge(iframeWin);
			this.preloadRendererCleanups.push(cleanupWebviewBridge);
			if (iframeWin.document) {
				const cleanupCtxMenu = installCustomContextMenuGuard(iframeWin.document);
				this.preloadRendererCleanups.push(cleanupCtxMenu);
			}
		} catch {
			// Ignore cross-origin or restricted iframe windows.
		}

		const busRenderer = this.ipcBus ? this.ipcBus.ipcRenderer : defaultIpcRenderer;
		const channelCleanups = new Map<string, Set<IpcRendererListener>>();
		const trackListener = (channel: string, listener: IpcRendererListener): void => {
			let set = channelCleanups.get(channel);
			if (!set) {
				set = new Set();
				channelCleanups.set(channel, set);
			}
			set.add(listener);
			let frameSet = this.frameIpcListeners.get(channel);
			if (!frameSet) {
				frameSet = new Set();
				this.frameIpcListeners.set(channel, frameSet);
			}
			frameSet.add(listener);
			this.preloadRendererCleanups.push(() => {
				busRenderer.removeListener(channel, listener);
				set?.delete(listener);
				frameSet?.delete(listener);
			});
		};

		const frameIpcRenderer = {
			invoke: async <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => {
				const hostArgs = args.map(toHostIpcArg);
				const res = this.ipcBus
					? await this.ipcBus.invokeFromSender<T>(this.webContents, channel, ...hostArgs)
					: await busRenderer.invoke<T>(channel, ...hostArgs);
				return toFrameIpcArg(res, iframeWin) as T;
			},
			send: (channel: string, ...args: unknown[]): void => {
				const hostArgs = args.map(toHostIpcArg);
				if (this.ipcBus) {
					this.ipcBus.sendFromSender(this.webContents, channel, ...hostArgs);
				} else {
					busRenderer.send(channel, ...hostArgs);
				}
			},
			postMessage: (channel: string, message: unknown, _transfer?: unknown[]): void => {
				const hostMsg = toHostIpcArg(message);
				if (this.ipcBus) {
					this.ipcBus.sendFromSender(this.webContents, channel, hostMsg);
				} else {
					busRenderer.send(channel, hostMsg);
				}
			},
			sendSync: (channel: string, ...args: unknown[]): unknown => {
				if (this.sendSyncFn) {
					return this.sendSyncFn(channel, ...args);
				}
				return undefined;
			},
			on: (channel: string, listener: IpcRendererListener) => {
				busRenderer.on(channel, listener);
				trackListener(channel, listener);
				return frameIpcRenderer;
			},
			once: (channel: string, listener: IpcRendererListener) => {
				const wrapped: IpcRendererListener = (event, ...args) => {
					busRenderer.removeListener(channel, wrapped);
					channelCleanups.get(channel)?.delete(wrapped);
					this.frameIpcListeners.get(channel)?.delete(wrapped);
					listener(event, ...args);
				};
				busRenderer.on(channel, wrapped);
				trackListener(channel, wrapped);
				return frameIpcRenderer;
			},
			removeListener: (channel: string, listener: IpcRendererListener) => {
				busRenderer.removeListener(channel, listener);
				channelCleanups.get(channel)?.delete(listener);
				this.frameIpcListeners.get(channel)?.delete(listener);
				return frameIpcRenderer;
			},
			off: (channel: string, listener: IpcRendererListener) => {
				busRenderer.removeListener(channel, listener);
				channelCleanups.get(channel)?.delete(listener);
				this.frameIpcListeners.get(channel)?.delete(listener);
				return frameIpcRenderer;
			},
			removeAllListeners: (channel?: string) => {
				if (channel) {
					const set = channelCleanups.get(channel);
					if (set) {
						for (const listener of [...set]) {
							busRenderer.removeListener(channel, listener);
						}
						set.clear();
					}
					this.frameIpcListeners.delete(channel);
				} else {
					for (const [ch, set] of channelCleanups) {
						for (const listener of [...set]) {
							busRenderer.removeListener(ch, listener);
						}
						set.clear();
					}
					this.frameIpcListeners.clear();
				}
				return frameIpcRenderer;
			},
		};
		this.frameIpcSenderRef = frameIpcRenderer;

		const frameContextBridge = {
			exposeInMainWorld: (apiKey: string, apiObj: unknown): void => {
				if (!apiKey || typeof apiKey !== 'string') {
					throw new TypeError('contextBridge.exposeInMainWorld requires a non-empty string key');
				}
				(iframeWin as unknown as Record<string, unknown>)[apiKey] = apiObj;
			},
		};

		const frameWebFrame = {
			setZoomFactor: (factor: number): void => {
				this.webContents.setZoomFactor(factor);
			},
			getZoomFactor: (): number => this.webContents.getZoomFactor(),
			setZoomLevel: (level: number): void => {
				this.webContents.setZoomLevel(level);
			},
			getZoomLevel: (): number => this.webContents.getZoomLevel(),
			setVisualZoomLevelLimits: (min: number, max: number): Promise<void> =>
				this.webContents.setVisualZoomLevelLimits(min, max),
			insertCSS: (css: string): Promise<string> => this.webContents.insertCSS(css),
			executeJavaScript: (code: string, userGesture?: boolean): Promise<unknown> =>
				this.webContents.executeJavaScript(code, userGesture),
		};

		const frameWebUtils = {
			getPathForFile: (file: { name?: string; path?: string } | null | undefined): string =>
				file?.path || file?.name || '',
		};

		const electronRendererModule = {
			ipcRenderer: frameIpcRenderer,
			contextBridge: frameContextBridge,
			webFrame: frameWebFrame,
			webUtils: frameWebUtils,
			clipboard: this.clipboardRef ?? {
				readText: () => '',
				writeText: () => undefined,
				readHTML: () => '',
				writeHTML: () => undefined,
				clear: () => undefined,
			},
			shell: this.shellRef ?? {
				openExternal: async () => undefined,
				openPath: async () => '',
				showItemInFolder: () => undefined,
				trashItem: async () => undefined,
				beep: () => undefined,
			},
		};

		// Provide query string from currentUrl when running in a srcdoc frame whose location.search is empty.
		let preloadLocation: Location | Record<string, unknown> = iframeWin.location;
		try {
			if (!iframeWin.location.search && this.currentUrl) {
				const parsedUrl = new URL(this.currentUrl);
				if (parsedUrl.search) {
					preloadLocation = {
						href: this.currentUrl,
						protocol: parsedUrl.protocol,
						host: parsedUrl.host,
						hostname: parsedUrl.hostname,
						pathname: parsedUrl.pathname,
						search: parsedUrl.search,
						hash: parsedUrl.hash,
						origin: parsedUrl.origin,
						toString: () => this.currentUrl,
					};
				}
			}
		} catch {
			preloadLocation = iframeWin.location;
		}

		const appRoot = this.appPath ?? '/opt/electron-app/resources/app.asar';
		const preloadCache: Record<string, { exports: unknown; id: string; filename: string; loaded: boolean }> = {};

		const resolveRelative = (baseDirRel: string, request: string): string | null => {
			let candidate = request.replace(/\\/g, '/');
			if (candidate.startsWith(`${appRoot}/`)) {
				candidate = candidate.slice(appRoot.length + 1);
			} else if (candidate.startsWith('./') || candidate.startsWith('../') || candidate === '.' || candidate === '..') {
				candidate = baseDirRel ? `${baseDirRel}/${candidate}` : candidate;
			} else if (candidate.startsWith('/')) {
				candidate = candidate.slice(1);
			} else {
				return null;
			}
			const norm = normalizePosixPath(candidate).replace(/^\/+/, '');
			for (const probe of [norm, `${norm}.js`, `${norm}.cjs`, `${norm}.json`, `${norm}/index.js`]) {
				if (asar.exists(probe) && asar.stat(probe).isFile()) return probe;
			}
			return null;
		};

		const loadPreloadModule = (rel: string): unknown => {
			const normRel = normalizePosixPath(rel).replace(/^\/+/, '');
			if (Object.prototype.hasOwnProperty.call(preloadCache, normRel)) {
				return preloadCache[normRel].exports;
			}
			const fullFilename = `${appRoot}/${normRel}`;
			const fullDirname = dirnamePosix(fullFilename) || '/';
			const relDir = dirnamePosix(normRel);
			const modRecord = {
				id: fullFilename,
				filename: fullFilename,
				exports: {} as Record<string, unknown>,
				loaded: false,
			};
			preloadCache[normRel] = modRecord;

			if (normRel.endsWith('.json')) {
				modRecord.exports = JSON.parse(asar.readText(normRel)) as Record<string, unknown>;
				modRecord.loaded = true;
				return modRecord.exports;
			}

			const source = asar.readText(normRel);
			const localRequire = (request: string): unknown => {
				if (request === 'electron' || request === 'electron/renderer' || request === 'electron/common') {
					return electronRendererModule;
				}
				const target = resolveRelative(relDir, request);
				if (target) return loadPreloadModule(target);
				console.warn(`[electron/preload] Stubbing unresolved module '${request}' requested by '${normRel}'`);
				return {};
			};

			const preloadProcEmitter = new EventEmitterShim();
			const preloadProcess = {
				platform: 'linux',
				arch: 'x64',
				version: 'v22.12.0',
				versions: {
					node: '22.12.0',
					electron: '34.0.0',
					chrome: '132.0.0.0',
					v8: '13.2.0',
				},
				type: 'renderer',
				sandboxed: Boolean(this.webPreferences.sandbox),
				contextIsolated: Boolean(this.webPreferences.contextIsolation),
				argv: ['electron', ...(this.webPreferences.additionalArguments ?? [])],
				env: {},
				pid: 1000 + this.id,
				execPath: '/opt/electron-app/electron',
				resourcesPath: this.appPath ? dirnamePosix(this.appPath) : '/opt/electron-app/resources',
				cwd: () => '/',
				getProcessMemoryInfo: async () => ({
					residentSet: 65536,
					private: 32768,
					shared: 16384,
				}),
				nextTick: (cb: (...a: unknown[]) => void, ...a: unknown[]) => queueMicrotask(() => cb(...a)),
				on: (ev: string, fn: (...a: unknown[]) => void) => {
					preloadProcEmitter.on(ev, fn);
					return preloadProcess;
				},
				once: (ev: string, fn: (...a: unknown[]) => void) => {
					preloadProcEmitter.once(ev, fn);
					return preloadProcess;
				},
				off: (ev: string, fn: (...a: unknown[]) => void) => {
					preloadProcEmitter.off(ev, fn);
					return preloadProcess;
				},
				removeListener: (ev: string, fn: (...a: unknown[]) => void) => {
					preloadProcEmitter.removeListener(ev, fn);
					return preloadProcess;
				},
				emit: (ev: string, ...a: unknown[]) => preloadProcEmitter.emit(ev, ...a),
			};

			// Compile preload in the iframe's own realm so window.postMessage() sets
			// MessageEvent.source === iframeWin (required by VS Code's acquirePort check).
			const FrameFunction =
				(iframeWin as unknown as { Function?: FunctionConstructor }).Function ?? Function;
			const fn = new FrameFunction(
				'exports',
				'require',
				'module',
				'__filename',
				'__dirname',
				'process',
				'Buffer',
				'window',
				'self',
				'document',
				'location',
				'globalThis',
				`${source}\n//# sourceURL=${fullFilename}`
			);
			fn(
				modRecord.exports,
				localRequire,
				modRecord,
				fullFilename,
				fullDirname,
				preloadProcess,
				BufferShim,
				iframeWin,
				iframeWin,
				iframeWin.document,
				preloadLocation,
				iframeWin
			);
			modRecord.loaded = true;
			return modRecord.exports;
		};

		// Normalize vscode-file:// URLs and route cross-origin fetches through wispFetch.
		try {
			const origin = iframeWin.location?.origin || '';
			const rewriteVscodeUrl = (raw: string): string => {
				if (!raw.startsWith('vscode-file://')) return raw;
				const mapped = this.resolveSameOriginIframeUrl(raw);
				if (!mapped) return raw;
				return origin && mapped.startsWith('/') ? `${origin}${mapped}` : mapped;
			};

			let fileRootVal: unknown = undefined;
			Object.defineProperty(iframeWin, '_VSCODE_FILE_ROOT', {
				configurable: true,
				enumerable: true,
				get() {
					return fileRootVal;
				},
				set(val: unknown) {
					fileRootVal = typeof val === 'string' && val.startsWith('vscode-file://') ? rewriteVscodeUrl(val) : val;
				},
			});

			const nativeFetch = iframeWin.fetch?.bind(iframeWin);
			if (nativeFetch) {
				iframeWin.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
					const rawUrl =
						typeof input === 'string'
							? input
							: input instanceof URL
								? input.href
								: input && typeof input === 'object' && 'url' in input
									? String(input.url)
									: '';
					if (rawUrl.startsWith('vscode-file://')) {
						const mapped = rewriteVscodeUrl(rawUrl);
						return nativeFetch(mapped, init);
					}
					if (/^https?:\/\//i.test(rawUrl)) {
						try {
							const parsed = new URL(rawUrl);
							if (origin && parsed.origin !== origin) {
								return wispFetch(rawUrl, init);
							}
						} catch {
							// Fall through to nativeFetch.
						}
					}
					return nativeFetch(input, init);
				}) as typeof iframeWin.fetch;
			}
		} catch {
			// Ignore frame globals wrapping errors.
		}

		try {
			loadPreloadModule(preloadRel);
		} catch (err) {
			console.error(`[electron/preload] Failed to execute preload '${preloadRel}':`, err);
		}
	}

	private resolveSameOriginIframeUrl(rawUrl: string): string | null {
		if (this.resolveSchemeToIframeUrlFn) {
			const custom = this.resolveSchemeToIframeUrlFn(rawUrl);
			if (custom) return custom;
		}
		if (!rawUrl.startsWith('vscode-file://')) return null;
		let parsed: URL;
		try {
			parsed = new URL(rawUrl);
		} catch {
			return null;
		}
		const decodedPath = decodeURIComponent(parsed.pathname);
		let rel = '';
		if (this.appPath && decodedPath.startsWith(`${this.appPath}/`)) {
			rel = decodedPath.slice(this.appPath.length + 1);
		} else {
			const asarMarker = '/app.asar/';
			const idx = decodedPath.indexOf(asarMarker);
			if (idx !== -1) {
				rel = decodedPath.slice(idx + asarMarker.length);
			} else {
				const outIdx = decodedPath.indexOf('/out/');
				if (outIdx !== -1) {
					rel = decodedPath.slice(outIdx + 1);
				} else {
					rel = decodedPath.replace(/^\/+/, '');
				}
			}
		}
		if (!rel) return null;
		const suffix = `${parsed.search || ''}${parsed.hash || ''}`;
		return `/electron-apps/vscode/app/${rel}${suffix}`;
	}

	private registerPreloadToken(): string | null {
		this.cleanupPreloadHook();
		const preloadRel = this.webPreferences.preload
			? this.resolvePreloadAsarPath(this.webPreferences.preload)
			: null;
		if (!preloadRel || !this.asar || typeof window === 'undefined') {
			return null;
		}

		const hostWin = window as unknown as {
			__vibeosElectronPreloads?: Record<string, (iframeWin: Window) => void>;
		};
		if (!hostWin.__vibeosElectronPreloads) {
			hostWin.__vibeosElectronPreloads = {};
		}
		const token = `vibeos_preload_${this.id}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
		this.preloadToken = token;
		hostWin.__vibeosElectronPreloads[token] = (iframeWin: Window) => {
			this.runPreloadInFrame(preloadRel, iframeWin);
		};
		return token;
	}

	private prepareHtmlWithPreload(html: string): string {
		const token = this.registerPreloadToken();
		if (!token) {
			return html;
		}

		const hookScript = `<script>(function(){try{var p=window.parent&&window.parent.__vibeosElectronPreloads;if(p&&typeof p[${JSON.stringify(token)}]==="function"){p[${JSON.stringify(token)}](window);}}catch(e){console.error("[vibeos/electron-preload]",e);}})();</script>`;
		if (/<head(?:\s[^>]*)?>/i.test(html)) {
			return html.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}${hookScript}`);
		}
		if (/<html(?:\s[^>]*)?>/i.test(html)) {
			return html.replace(/<html(?:\s[^>]*)?>/i, (m) => `${m}${hookScript}`);
		}
		return `${hookScript}${html}`;
	}

	private closeWindowForReplacement(): void {
		if (!this.desktopWindow) return;
		this.cleanupProxiedWebview();
		this.disconnectObserver?.();
		this.disconnectObserver = null;
		this.stateChangeCleanup?.();
		this.stateChangeCleanup = null;
		this.replacingWindow = true;
		try {
			this.desktopWindow.close();
		} finally {
			this.replacingWindow = false;
			this.desktopWindow = null;
			this.desktopWindowKind = null;
			this.currentViewCleanup = null;
		}
	}

	private watchExternalWindow(win: DesktopWindow): void {
		this.disconnectObserver?.();
		this.disconnectObserver = null;
		this.stateChangeCleanup?.();
		this.stateChangeCleanup = null;
		const root = win.element;
		const parent = root.parentNode;
		if (!parent || typeof MutationObserver === 'undefined') return;
		const observer = new MutationObserver(() => {
			if (!root.isConnected && !this.replacingWindow) {
				this.handleClosed();
			}
		});
		observer.observe(parent, { childList: true });
		this.disconnectObserver = () => observer.disconnect();
	}

	private bindWindowStateSync(win: DesktopWindow): void {
		this.stateChangeCleanup?.();
		this.stateChangeCleanup = null;
		this.lastSyncedMaximized = win.isMaximized();
		if (typeof win.onStateChange !== 'function') return;
		this.stateChangeCleanup = win.onStateChange(({ maximized, focused }) => {
			if (this.destroyed) return;
			if (maximized !== this.lastSyncedMaximized) {
				this.lastSyncedMaximized = maximized;
				this.emit(maximized ? 'maximize' : 'unmaximize');
			}
			if (focused !== this.focused) {
				this.focused = focused;
				this.emit(focused ? 'focus' : 'blur');
			}
		});
	}

	private isHostWindowFrameless(win: DesktopWindow): boolean {
		const cl = win.element?.classList;
		if (cl) {
			if (cl.contains('vo-window-frameless') || cl.contains('vbe-frameless')) {
				return true;
			}
			// Framed host shells (.vbe-win/.vbe-window in ElectronWindowsHost or framed .vo-window)
			// keep their own titlebar and chrome; overwriting win.element styles would hide the
			// titlebar background while leaving caption buttons and title text floating.
			if (cl.contains('vbe-win') || cl.contains('vbe-window') || cl.contains('vo-window')) {
				return false;
			}
		}
		return this.isFrameless();
	}

	private applyWindowStyle(win: DesktopWindow): void {
		const hostFrameless = this.isHostWindowFrameless(win);
		if (this.transparent) {
			if (hostFrameless) {
				win.element.style.background = 'transparent';
				win.element.style.boxShadow = 'none';
				win.element.style.border = 'none';
				win.content.style.background = 'transparent';
			}
		} else if (this.backgroundColor) {
			win.content.style.backgroundColor = this.backgroundColor;
			if (hostFrameless) {
				win.element.style.background = this.backgroundColor;
			}
		}
		if (this.appId) {
			win.setAppId(this.appId);
		}
		if (this.skipTaskbar) {
			win.element.dataset.gtkSkipTaskbar = 'true';
			win.element.dataset.skipTaskbar = 'true';
		} else {
			delete win.element.dataset.gtkSkipTaskbar;
			delete win.element.dataset.skipTaskbar;
		}
		if (this.alwaysOnTop) {
			win.setKeepAbove(true);
		}
		if (this.opacity < 1) {
			win.element.style.opacity = String(this.opacity);
		} else {
			win.element.style.opacity = '';
		}
		win.element.classList.toggle('vo-xfwm-fullscreen', this.fullScreen);
		if (!this.visible) {
			win.element.style.display = 'none';
		}
	}

	private bindFramelessDragInFrame(frame: HTMLIFrameElement): void {
		this.currentDragCleanup?.();
		this.currentDragCleanup = null;
		this.hideAltMenuBar();
		this.altKeyHostCleanup?.();
		this.altKeyHostCleanup = null;
		if (!this.isFrameless()) return;

		let activeCleanup: (() => void) | null = null;

		const attachToDocument = (): void => {
			activeCleanup?.();
			activeCleanup = null;
			let doc: Document | null = null;
			let cw: (Window & typeof globalThis) | null = null;
			try {
				doc = frame.contentDocument;
				cw = frame.contentWindow as (Window & typeof globalThis) | null;
			} catch {
				return;
			}
			if (!doc || !cw) return;

			const interactiveSelector =
				'button, a, input, select, textarea, [contenteditable="true"], [role="button"], [role="menuitem"], [role="tab"], .monaco-action-bar, .menubar-menu-button, .window-controls-container, [data-testid="custom-window-controls"]';
			const titlebarSelector =
				'.part.titlebar, .titlebar-container, .titlebar-left, .titlebar-center, .titlebar-right, .titlebar-drag-region, [data-testid="titlebar"]';

			// Firefox drops -webkit-app-region from CSSOM, so also parse raw <style> blocks
			// and inline style attributes to detect drag/no-drag regions in every browser.
			const collectAppRegionSelectors = (): { drag: string[]; noDrag: string[] } => {
				const drag: string[] = [];
				const noDrag: string[] = [];
				if (!doc) return { drag, noDrag };
				const styleEls = doc.querySelectorAll('style');
				const ruleRe = /([^{}]+)\{([^{}]+)\}/g;
				const regionRe = /(?:^|;)\s*(?:-webkit-)?app-region\s*:\s*(drag|no-drag)\b/i;
				for (const styleEl of styleEls) {
					const css = (styleEl.textContent ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
					ruleRe.lastIndex = 0;
					let match: RegExpExecArray | null;
					while ((match = ruleRe.exec(css)) !== null) {
						const reg = regionRe.exec(match[2]);
						if (!reg) continue;
						const mode = reg[1].toLowerCase();
						for (const rawSel of match[1].split(',')) {
							const sel = rawSel.trim();
							if (!sel || sel.startsWith('@')) continue;
							if (mode === 'no-drag') noDrag.push(sel);
							else drag.push(sel);
						}
					}
				}
				return { drag, noDrag };
			};

			const rawAttrRegionRe = /(?:^|;)\s*(?:-webkit-)?app-region\s*:\s*(drag|no-drag)\b/i;

			const matchesAnySelector = (el: Element, selectors: string[]): boolean => {
				for (const sel of selectors) {
					try {
						if (el.matches(sel)) return true;
					} catch {
						// Ignore unsupported pseudo-selectors.
					}
				}
				return false;
			};

			const isDragRegion = (target: EventTarget | null, clientY?: number): boolean => {
				if (!target || !cw) return false;
				let cur: Element | null =
					target instanceof cw.Element
						? target
						: target instanceof cw.Node
							? (target as Node).parentElement
							: null;
				if (!cur) return false;
				if (cur.closest(interactiveSelector)) return false;

				const parsedRegions = collectAppRegionSelectors();

				while (cur) {
					const computed = cw.getComputedStyle(cur);
					const inlineStyle = (cur as HTMLElement).style;
					let region = (
						computed.getPropertyValue('-webkit-app-region') ||
						computed.getPropertyValue('app-region') ||
						inlineStyle?.getPropertyValue('-webkit-app-region') ||
						inlineStyle?.getPropertyValue('app-region') ||
						''
					)
						.trim()
						.toLowerCase();
					if (!region) {
						const rawStyle = cur.getAttribute('style');
						if (rawStyle) {
							const m = rawAttrRegionRe.exec(rawStyle);
							if (m) region = m[1].toLowerCase();
						}
					}
					if (region === 'no-drag') return false;
					if (region === 'drag') return true;
					if (parsedRegions.noDrag.length > 0 && matchesAnySelector(cur, parsedRegions.noDrag)) {
						return false;
					}
					if (parsedRegions.drag.length > 0 && matchesAnySelector(cur, parsedRegions.drag)) {
						return true;
					}
					if (cur.matches(titlebarSelector)) {
						return true;
					}
					cur = cur.parentElement;
				}

				// Firefox strips -webkit-app-region from CSSOM and inline style attributes,
				// so treat the top 38px titlebar band outside interactive controls as draggable.
				if (typeof clientY === 'number' && clientY <= 38) {
					return true;
				}

				// Fallback for small non-resizable frameless splash windows (e.g. Vesktop splash)
				// whose external stylesheet rules may be stripped by non-Chromium browsers.
				if (!this.resizable && this.bounds.width <= 520 && this.bounds.height <= 520) {
					return true;
				}
				return false;
			};

			let stopActiveDrag: (() => void) | null = null;

			const onPointerDown = (event: PointerEvent): void => {
				if (event.button !== 0 || this.destroyed || !this.desktopWindow) return;
				if (!isDragRegion(event.target, event.clientY)) return;
				event.preventDefault();
				stopActiveDrag?.();
				const win = this.desktopWindow;
				const remoteControl = window.__vibeosIdeHostBridge?.windowControl;
				const pointerId = event.pointerId;
				const captureEl = event.target instanceof cw.Element ? event.target : null;
				try {
					captureEl?.setPointerCapture(pointerId);
				} catch {
					// Ignore if target cannot capture pointer.
				}

				let startScreenX = event.screenX;
				let startScreenY = event.screenY;

				if (remoteControl) {
					remoteControl.dragStart(startScreenX, startScreenY);

					const onRemoteMove = (moveEvent: PointerEvent): void => {
						if (moveEvent.pointerId !== pointerId) return;
						if (this.destroyed || !this.desktopWindow) {
							stopRemoteDrag();
							return;
						}
						if ((moveEvent.buttons & 1) === 0) {
							stopRemoteDrag();
							return;
						}
						remoteControl.dragMove(
							moveEvent.screenX - startScreenX,
							moveEvent.screenY - startScreenY
						);
					};

					const onRemoteKeyDown = (keyEvent: KeyboardEvent): void => {
						if (keyEvent.key === 'Escape') stopRemoteDrag();
					};

					const stopRemoteDrag = (): void => {
						window.removeEventListener('pointermove', onRemoteMove, true);
						window.removeEventListener('pointerup', stopRemoteDrag, true);
						window.removeEventListener('pointercancel', stopRemoteDrag, true);
						window.removeEventListener('keydown', onRemoteKeyDown, true);
						try {
							cw?.removeEventListener('pointermove', onRemoteMove, true);
							cw?.removeEventListener('pointerup', stopRemoteDrag, true);
							cw?.removeEventListener('pointercancel', stopRemoteDrag, true);
							cw?.removeEventListener('keydown', onRemoteKeyDown, true);
							if (captureEl?.hasPointerCapture(pointerId)) {
								captureEl.releasePointerCapture(pointerId);
							}
						} catch {
							// Ignore if iframe navigated away.
						}
						remoteControl.dragEnd();
						stopActiveDrag = null;
					};

					stopActiveDrag = stopRemoteDrag;
					window.addEventListener('pointermove', onRemoteMove, true);
					window.addEventListener('pointerup', stopRemoteDrag, true);
					window.addEventListener('pointercancel', stopRemoteDrag, true);
					window.addEventListener('keydown', onRemoteKeyDown, true);
					try {
						cw?.addEventListener('pointermove', onRemoteMove, true);
						cw?.addEventListener('pointerup', stopRemoteDrag, true);
						cw?.addEventListener('pointercancel', stopRemoteDrag, true);
						cw?.addEventListener('keydown', onRemoteKeyDown, true);
					} catch {
						// Ignore if iframe is cross-origin.
					}
					return;
				}

				win.focus();

				let startLeft = win.element.offsetLeft;
				let startTop = win.element.offsetTop;
				let startWidth = win.element.offsetWidth;
				let startHeight = win.element.offsetHeight;
				let dragging = false;

				const onPointerMove = (moveEvent: PointerEvent): void => {
					if (moveEvent.pointerId !== pointerId) return;
					if (this.destroyed || !this.desktopWindow) {
						stopDrag();
						return;
					}
					if ((moveEvent.buttons & 1) === 0) {
						stopDrag();
						return;
					}
					const dx = moveEvent.screenX - startScreenX;
					const dy = moveEvent.screenY - startScreenY;
					if (!dragging) {
						if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
						dragging = true;
						if (win.isMaximized() && this.maximizable && this.resizable) {
							win.toggleMaximize();
							if (this.lastSyncedMaximized) {
								this.lastSyncedMaximized = false;
								this.emit('unmaximize');
							}
							startLeft = win.element.offsetLeft;
							startTop = win.element.offsetTop;
							startWidth = win.element.offsetWidth;
							startHeight = win.element.offsetHeight;
							startScreenX = moveEvent.screenX;
							startScreenY = moveEvent.screenY;
						}
					}
					const nextX = startLeft + (moveEvent.screenX - startScreenX);
					const nextY = startTop + (moveEvent.screenY - startScreenY);
					this.bounds.x = nextX;
					this.bounds.y = nextY;
					win.setBounds(nextX, nextY, startWidth, startHeight);
					this.emit('move');
				};

				const onKeyDown = (keyEvent: KeyboardEvent): void => {
					if (keyEvent.key === 'Escape') stopDrag();
				};

				const stopDrag = (): void => {
					window.removeEventListener('pointermove', onPointerMove, true);
					window.removeEventListener('pointerup', stopDrag, true);
					window.removeEventListener('pointercancel', stopDrag, true);
					window.removeEventListener('keydown', onKeyDown, true);
					try {
						cw?.removeEventListener('pointermove', onPointerMove, true);
						cw?.removeEventListener('pointerup', stopDrag, true);
						cw?.removeEventListener('pointercancel', stopDrag, true);
						cw?.removeEventListener('keydown', onKeyDown, true);
						if (captureEl?.hasPointerCapture(pointerId)) {
							captureEl.releasePointerCapture(pointerId);
						}
					} catch {
						// Ignore if iframe navigated away.
					}
					stopActiveDrag = null;
				};

				stopActiveDrag = stopDrag;
				window.addEventListener('pointermove', onPointerMove, true);
				window.addEventListener('pointerup', stopDrag, true);
				window.addEventListener('pointercancel', stopDrag, true);
				window.addEventListener('keydown', onKeyDown, true);
				try {
					cw?.addEventListener('pointermove', onPointerMove, true);
					cw?.addEventListener('pointerup', stopDrag, true);
					cw?.addEventListener('pointercancel', stopDrag, true);
					cw?.addEventListener('keydown', onKeyDown, true);
				} catch {
					// Ignore if iframe is cross-origin.
				}
			};

			const onDblClick = (event: MouseEvent): void => {
				if (this.destroyed || !this.desktopWindow) return;
				if (!this.maximizable || !this.resizable) return;
				if (!isDragRegion(event.target, event.clientY)) return;
				const remoteControl = window.__vibeosIdeHostBridge?.windowControl;
				if (remoteControl) {
					void remoteControl.titlebarDblClick().catch(() => {});
					return;
				}
				this.desktopWindow.toggleMaximize();
				const nextMax = this.desktopWindow.isMaximized();
				if (nextMax !== this.lastSyncedMaximized) {
					this.lastSyncedMaximized = nextMax;
					this.emit(nextMax ? 'maximize' : 'unmaximize');
				}
			};

			// Capture standalone Alt press-and-release inside the app frame to toggle the GTK3 menubar
			// without letting Firefox/Chromium steal Alt for the browser menu bar.
			let frameAltAlone = false;
			const onFrameKeyDown = (event: KeyboardEvent): void => {
				if (event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
					if (!event.repeat) frameAltAlone = true;
					event.preventDefault();
					return;
				}
				if (frameAltAlone) frameAltAlone = false;
				if (event.key === 'Escape' && this.altMenuBarEl) {
					this.hideAltMenuBar();
				}
			};
			const onFrameKeyUp = (event: KeyboardEvent): void => {
				if (event.key === 'Alt' && frameAltAlone) {
					frameAltAlone = false;
					event.preventDefault();
					this.toggleAltMenuBar();
				}
			};
			const onFrameBlur = (): void => {
				frameAltAlone = false;
			};

			doc.addEventListener('pointerdown', onPointerDown, true);
			doc.addEventListener('dblclick', onDblClick);
			cw.addEventListener('keydown', onFrameKeyDown, true);
			cw.addEventListener('keyup', onFrameKeyUp, true);
			cw.addEventListener('blur', onFrameBlur);
			activeCleanup = () => {
				stopActiveDrag?.();
				try {
					doc?.removeEventListener('pointerdown', onPointerDown, true);
					doc?.removeEventListener('dblclick', onDblClick);
					cw?.removeEventListener('keydown', onFrameKeyDown, true);
					cw?.removeEventListener('keyup', onFrameKeyUp, true);
					cw?.removeEventListener('blur', onFrameBlur);
				} catch {
					// Ignore teardown errors if the iframe navigated away.
				}
			};
		};

		this.installHostAltMenuListener();

		frame.addEventListener('load', attachToDocument);
		try {
			if (frame.contentDocument?.readyState === 'complete') {
				attachToDocument();
			}
		} catch {
			// Cross-origin frame.
		}

		this.currentDragCleanup = () => {
			frame.removeEventListener?.('load', attachToDocument);
			activeCleanup?.();
			activeCleanup = null;
			this.hideAltMenuBar();
			this.altKeyHostCleanup?.();
			this.altKeyHostCleanup = null;
		};
	}

	private installHostAltMenuListener(): void {
		if (typeof window === 'undefined' || this.altKeyHostCleanup) return;
		let hostAltAlone = false;
		const isActiveWindow = (): boolean => {
			if (this.destroyed || !this.desktopWindow) return false;
			if (this.focused) return true;
			const activeEl = document.activeElement;
			return Boolean(activeEl && this.desktopWindow.element.contains(activeEl));
		};
		const onHostKeyDown = (event: KeyboardEvent): void => {
			if (!isActiveWindow()) return;
			if (event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
				if (!event.repeat) hostAltAlone = true;
				event.preventDefault();
				return;
			}
			if (hostAltAlone) hostAltAlone = false;
			if (event.key === 'Escape' && this.altMenuBarEl) {
				this.hideAltMenuBar();
			}
		};
		const onHostKeyUp = (event: KeyboardEvent): void => {
			if (event.key === 'Alt' && hostAltAlone) {
				hostAltAlone = false;
				if (isActiveWindow()) {
					event.preventDefault();
					this.toggleAltMenuBar();
				}
			}
		};
		const onHostBlur = (): void => {
			hostAltAlone = false;
		};
		const onRunnerToggle = (): void => {
			if (!this.destroyed && this.desktopWindow) {
				this.toggleAltMenuBar();
			}
		};

		window.addEventListener('keydown', onHostKeyDown, true);
		window.addEventListener('keyup', onHostKeyUp, true);
		window.addEventListener('blur', onHostBlur);
		window.addEventListener('vibeos-alt-menu-toggle', onRunnerToggle);
		this.altKeyHostCleanup = () => {
			window.removeEventListener('keydown', onHostKeyDown, true);
			window.removeEventListener('keyup', onHostKeyUp, true);
			window.removeEventListener('blur', onHostBlur);
			window.removeEventListener('vibeos-alt-menu-toggle', onRunnerToggle);
		};
	}

	private buildAltMenuModel(): Array<{
		label: string;
		items: Array<{
			type?: string;
			label?: string;
			accelerator?: string;
			enabled?: boolean;
			action?: () => void;
		}>;
	}> {
		const stripAmp = (s: string): string => s.replace(/&/g, '').trim();
		const runEditCommand = (cmd: string): void => {
			try {
				const frameDoc = this.currentIframe?.contentDocument;
				if (frameDoc) {
					frameDoc.execCommand(cmd);
					return;
				}
			} catch {
				// Ignore cross-origin restrictions.
			}
			try {
				document.execCommand(cmd);
			} catch {
				// Ignore unsupported execCommand.
			}
		};
		const runRole = (roleRaw: string): void => {
			const role = roleRaw.toLowerCase();
			if (role === 'reload') this.webContents.reload();
			else if (role === 'forcereload') this.webContents.reloadIgnoringCache();
			else if (role === 'zoomin') this.webContents.setZoomFactor(Math.min(3, this.zoomFactor + 0.1));
			else if (role === 'zoomout') this.webContents.setZoomFactor(Math.max(0.5, this.zoomFactor - 0.1));
			else if (role === 'resetzoom') this.webContents.setZoomFactor(1);
			else if (role === 'togglefullscreen') this.setFullScreen(!this.fullScreen);
			else if (role === 'minimize') this.minimize();
			else if (role === 'close' || role === 'quit') this.close();
			else if (role === 'undo' || role === 'redo' || role === 'cut' || role === 'copy' || role === 'paste' || role === 'selectall') {
				runEditCommand(role === 'selectall' ? 'selectAll' : role);
			}
		};

		const rawAppMenu = (this.windowMenu ?? this.getApplicationMenuFn?.()) as
			| { items?: Array<Record<string, unknown>> }
			| null
			| undefined;
		if (rawAppMenu && Array.isArray(rawAppMenu.items) && rawAppMenu.items.length > 0) {
			const parsed: Array<{
				label: string;
				items: Array<{
					type?: string;
					label?: string;
					accelerator?: string;
					enabled?: boolean;
					action?: () => void;
				}>;
			}> = [];
			for (const topItem of rawAppMenu.items) {
				if (!topItem || topItem.visible === false) continue;
				const label = stripAmp(String(topItem.label || topItem.role || ''));
				if (!label) continue;
				const rawSub = topItem.submenu as
					| { items?: Array<Record<string, unknown>> }
					| Array<Record<string, unknown>>
					| undefined;
				const subEntries = Array.isArray(rawSub)
					? rawSub
					: rawSub && Array.isArray(rawSub.items)
						? rawSub.items
						: [];
				const mappedSub = subEntries
					.filter((entry) => entry && entry.visible !== false)
					.map((entry) => {
						if (entry.type === 'separator') {
							return { type: 'separator' };
						}
						const subLabel = stripAmp(String(entry.label || entry.role || 'Item'));
						const clickFn = typeof entry.click === 'function' ? (entry.click as (item: unknown, win: unknown, ev: unknown) => void) : null;
						const role = typeof entry.role === 'string' ? entry.role : '';
						return {
							label: subLabel,
							accelerator: typeof entry.accelerator === 'string' ? entry.accelerator : undefined,
							enabled: entry.enabled !== false,
							action: () => {
								if (clickFn) {
									clickFn(entry, this, {});
								} else if (role) {
									runRole(role);
								}
							},
						};
					});
				if (mappedSub.length > 0) {
					parsed.push({ label, items: mappedSub });
				}
			}
			if (parsed.length > 0) {
				return parsed;
			}
		}

		return [
			{
				label: 'File',
				items: [
					{ label: 'Reload', accelerator: 'Ctrl+R', action: () => this.webContents.reload() },
					{ type: 'separator' },
					{ label: 'Close Window', accelerator: 'Ctrl+W', action: () => this.close() },
				],
			},
			{
				label: 'Edit',
				items: [
					{ label: 'Undo', accelerator: 'Ctrl+Z', action: () => runEditCommand('undo') },
					{ label: 'Redo', accelerator: 'Ctrl+Y', action: () => runEditCommand('redo') },
					{ type: 'separator' },
					{ label: 'Cut', accelerator: 'Ctrl+X', action: () => runEditCommand('cut') },
					{ label: 'Copy', accelerator: 'Ctrl+C', action: () => runEditCommand('copy') },
					{ label: 'Paste', accelerator: 'Ctrl+V', action: () => runEditCommand('paste') },
					{ type: 'separator' },
					{ label: 'Select All', accelerator: 'Ctrl+A', action: () => runEditCommand('selectAll') },
				],
			},
			{
				label: 'View',
				items: [
					{ label: 'Reload', accelerator: 'Ctrl+R', action: () => this.webContents.reload() },
					{ label: 'Force Reload', accelerator: 'Ctrl+Shift+R', action: () => this.webContents.reloadIgnoringCache() },
					{ type: 'separator' },
					{ label: 'Zoom In', accelerator: 'Ctrl++', action: () => runRole('zoomin') },
					{ label: 'Zoom Out', accelerator: 'Ctrl+-', action: () => runRole('zoomout') },
					{ label: 'Actual Size', accelerator: 'Ctrl+0', action: () => runRole('resetzoom') },
					{ type: 'separator' },
					{ label: 'Toggle Full Screen', accelerator: 'F11', action: () => this.setFullScreen(!this.fullScreen) },
				],
			},
			{
				label: 'Window',
				items: [
					{ label: 'Minimize', action: () => this.minimize() },
					{
						label: this.isMaximized() ? 'Unmaximize' : 'Maximize',
						action: () => (this.isMaximized() ? this.unmaximize() : this.maximize()),
					},
					{ type: 'separator' },
					{ label: 'Close', accelerator: 'Alt+F4', action: () => this.close() },
				],
			},
			{
				label: 'Help',
				items: [
					{
						label: `About ${this.title || this.appId || 'Application'}`,
						action: () => {
							const bridge = typeof window !== 'undefined' ? window.__vibeosIdeHostBridge : undefined;
							if (bridge && typeof bridge.showMessageBox === 'function') {
								void bridge.showMessageBox({
									title: `About ${this.title || this.appId || 'Application'}`,
									message: `${this.title || this.appId || 'Electron App'} running on vibeOS`,
									buttons: ['OK'],
								}).catch(() => {});
							}
						},
					},
				],
			},
		];
	}

	private hideAltMenuBar(): void {
		this.altMenuDismissCleanup?.();
		this.altMenuDismissCleanup = null;
		this.altMenuDropdownEl?.remove();
		this.altMenuDropdownEl = null;
		this.altMenuBarEl?.remove();
		this.altMenuBarEl = null;
	}

	private toggleAltMenuBar(): void {
		if (this.altMenuBarEl) {
			this.hideAltMenuBar();
			return;
		}
		if (this.destroyed || !this.desktopWindow) return;
		const host = this.desktopWindow.content;
		const menus = this.buildAltMenuModel();
		if (menus.length === 0) return;

		const bar = document.createElement('div');
		bar.className = 'vgtk-theme vo-electron-alt-menubar';
		bar.setAttribute('role', 'menubar');
		bar.style.cssText =
			'position:absolute;top:0;left:0;right:0;height:26px;z-index:99990;display:flex;align-items:center;gap:2px;padding:0 6px;background:var(--theme-bg-color,#2b2b2b);color:var(--theme-fg-color,#e8e8e8);border-bottom:1px solid var(--borders,rgba(255,255,255,0.12));font:12px/1 var(--vo-font-sans,system-ui,sans-serif);user-select:none;box-shadow:0 2px 8px rgba(0,0,0,0.35);';

		let openIndex = -1;
		const buttons: HTMLButtonElement[] = [];

		const closeDropdown = (): void => {
			this.altMenuDropdownEl?.remove();
			this.altMenuDropdownEl = null;
			for (const b of buttons) {
				b.style.background = 'transparent';
			}
			openIndex = -1;
		};

		const openDropdown = (idx: number): void => {
			closeDropdown();
			const menuDef = menus[idx];
			const btn = buttons[idx];
			if (!menuDef || !btn) return;
			openIndex = idx;
			btn.style.background = 'var(--theme-selected-bg-color,#3584e4)';

			const dropdown = document.createElement('div');
			dropdown.className = 'vgtk-theme vo-electron-alt-dropdown';
			dropdown.setAttribute('role', 'menu');
			dropdown.style.cssText =
				`position:absolute;top:26px;left:${btn.offsetLeft}px;min-width:190px;padding:4px 0;z-index:99991;background:var(--theme-bg-color,#2b2b2b);color:var(--theme-fg-color,#e8e8e8);border:1px solid var(--borders,rgba(255,255,255,0.16));border-radius:4px;box-shadow:0 6px 18px rgba(0,0,0,0.45);font:12px/1.3 var(--vo-font-sans,system-ui,sans-serif);user-select:none;`;

			for (const item of menuDef.items) {
				if (item.type === 'separator') {
					const sep = document.createElement('div');
					sep.style.cssText = 'height:1px;margin:4px 6px;background:var(--borders,rgba(255,255,255,0.12));';
					dropdown.appendChild(sep);
					continue;
				}
				const row = document.createElement('button');
				row.type = 'button';
				row.setAttribute('role', 'menuitem');
				row.disabled = item.enabled === false;
				row.style.cssText =
					'display:flex;align-items:center;justify-content:space-between;gap:16px;width:100%;padding:5px 12px;border:0;background:transparent;color:inherit;text-align:left;cursor:pointer;font:inherit;';
				if (row.disabled) {
					row.style.opacity = '0.45';
					row.style.cursor = 'default';
				}
				const lbl = document.createElement('span');
				lbl.textContent = item.label ?? '';
				row.appendChild(lbl);
				if (item.accelerator) {
					const acc = document.createElement('span');
					acc.textContent = item.accelerator;
					acc.style.cssText = 'opacity:0.65;font-size:11px;';
					row.appendChild(acc);
				}
				row.addEventListener('mouseenter', () => {
					if (!row.disabled) row.style.background = 'var(--theme-selected-bg-color,#3584e4)';
				});
				row.addEventListener('mouseleave', () => {
					row.style.background = 'transparent';
				});
				row.addEventListener('click', (ev) => {
					ev.stopPropagation();
					this.hideAltMenuBar();
					try {
						item.action?.();
					} catch {
						// Ignore menu action errors.
					}
				});
				dropdown.appendChild(row);
			}

			host.appendChild(dropdown);
			this.altMenuDropdownEl = dropdown;
		};

		menus.forEach((menuDef, idx) => {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.setAttribute('role', 'menuitem');
			btn.textContent = menuDef.label;
			btn.style.cssText =
				'padding:3px 8px;border:0;border-radius:3px;background:transparent;color:inherit;font:inherit;cursor:pointer;';
			btn.addEventListener('pointerdown', (ev) => {
				ev.stopPropagation();
				if (openIndex === idx) {
					closeDropdown();
				} else {
					openDropdown(idx);
				}
			});
			btn.addEventListener('mouseenter', () => {
				if (openIndex !== -1 && openIndex !== idx) {
					openDropdown(idx);
				}
			});
			buttons.push(btn);
			bar.appendChild(btn);
		});

		const onOutsidePointer = (ev: PointerEvent): void => {
			const t = ev.target as Node | null;
			if (t && (bar.contains(t) || this.altMenuDropdownEl?.contains(t))) return;
			this.hideAltMenuBar();
		};
		const onEscape = (ev: KeyboardEvent): void => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				this.hideAltMenuBar();
			}
		};

		window.addEventListener('pointerdown', onOutsidePointer, true);
		window.addEventListener('keydown', onEscape, true);
		this.altMenuDismissCleanup = () => {
			window.removeEventListener('pointerdown', onOutsidePointer, true);
			window.removeEventListener('keydown', onEscape, true);
		};

		host.appendChild(bar);
		this.altMenuBarEl = bar;
	}

	public getContentFrame(): HTMLIFrameElement | null {
		return this.currentIframe;
	}

	private showFallbackEditContextMenu(
		x: number,
		y: number,
		cw: Window & typeof globalThis,
		doc: Document,
		isEditable: boolean,
		selectionText: string
	): void {
		if (typeof document === 'undefined' || !document.body) return;
		for (const existing of document.querySelectorAll('.vo-electron-fallback-ctxmenu, .vo-electron-menu, [data-vo-electron-menu]')) {
			existing.remove();
		}

		// Real GTK3 popup surface + .g-menu DOM so the active XFCE GTK3 theme paints it natively.
		const surface = document.createElement('div');
		surface.className = 'vgtk-theme g-window background csd popup vgtk-menu-surface vo-electron-fallback-ctxmenu vo-electron-menu';
		surface.setAttribute('data-vgtk', '');
		surface.setAttribute('data-vo-electron-menu', 'true');
		surface.style.position = 'fixed';
		surface.style.display = 'flex';
		surface.style.flexDirection = 'column';
		surface.style.zIndex = '99999';
		surface.style.pointerEvents = 'none';
		surface.style.boxSizing = 'content-box';
		surface.style.margin = '0';
		surface.style.border = '0';
		surface.style.background = 'transparent';
		surface.style.boxShadow = 'none';

		const decoration = document.createElement('div');
		decoration.className = 'g-decoration';
		decoration.style.position = 'absolute';
		decoration.style.inset = '0';
		decoration.style.margin = '0';
		decoration.style.pointerEvents = 'none';

		const menu = document.createElement('div');
		menu.className = 'g-menu';
		menu.setAttribute('role', 'menu');
		menu.setAttribute('data-vgtk', '');
		menu.tabIndex = -1;
		menu.style.position = 'relative';
		menu.style.zIndex = '1';
		menu.style.pointerEvents = 'auto';
		menu.style.margin = '0';
		menu.style.outline = 'none';

		surface.appendChild(decoration);
		surface.appendChild(menu);

		const selectableRows: HTMLElement[] = [];
		let selectedIdx = -1;
		const selectRow = (idx: number): void => {
			if (selectedIdx >= 0 && selectableRows[selectedIdx]) {
				selectableRows[selectedIdx].removeAttribute('data-vgtk-menu-selected');
			}
			selectedIdx = idx;
			if (selectedIdx >= 0 && selectableRows[selectedIdx]) {
				selectableRows[selectedIdx].setAttribute('data-vgtk-menu-selected', '');
			}
		};

		const frameCleanups: Array<() => void> = [];
		let closed = false;
		const close = () => {
			if (closed) return;
			closed = true;
			surface.remove();
			window.removeEventListener('pointerdown', onOutside, true);
			window.removeEventListener('mousedown', onOutside, true);
			window.removeEventListener('contextmenu', onOutside, true);
			window.removeEventListener('keydown', onKey, true);
			window.removeEventListener('blur', close);
			window.removeEventListener('resize', close);
			for (const fn of frameCleanups) fn();
		};
		const onOutside = (ev: Event) => {
			if (!surface.contains(ev.target as Node | null)) close();
		};
		const onKey = (ev: KeyboardEvent) => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				ev.stopPropagation();
				close();
			} else if (ev.key === 'ArrowDown' && selectableRows.length > 0) {
				ev.preventDefault();
				selectRow((selectedIdx + 1) % selectableRows.length);
			} else if (ev.key === 'ArrowUp' && selectableRows.length > 0) {
				ev.preventDefault();
				selectRow(selectedIdx <= 0 ? selectableRows.length - 1 : selectedIdx - 1);
			} else if ((ev.key === 'Enter' || ev.key === ' ') && selectedIdx >= 0 && selectableRows[selectedIdx]) {
				ev.preventDefault();
				selectableRows[selectedIdx].click();
			}
		};

		const items: Array<{ label: string; accelerator: string; enabled: boolean; action: () => void }> = [];
		if (isEditable) {
			items.push({
				label: 'Cut',
				accelerator: 'Ctrl+X',
				enabled: Boolean(selectionText),
				action: () => {
					try {
						doc.execCommand('cut');
					} catch {
						// Ignore execCommand failures.
					}
				},
			});
		}
		items.push({
			label: 'Copy',
			accelerator: 'Ctrl+C',
			enabled: Boolean(selectionText),
			action: () => {
				try {
					if (selectionText && navigator.clipboard?.writeText) {
						void navigator.clipboard.writeText(selectionText);
					} else {
						doc.execCommand('copy');
					}
				} catch {
					// Ignore clipboard errors.
				}
			},
		});
		if (isEditable) {
			items.push({
				label: 'Paste',
				accelerator: 'Ctrl+V',
				enabled: true,
				action: () => {
					try {
						if (navigator.clipboard?.readText) {
							void navigator.clipboard.readText().then((txt) => {
								if (txt) doc.execCommand('insertText', false, txt);
							});
						} else {
							doc.execCommand('paste');
						}
					} catch {
						// Ignore paste errors.
					}
				},
			});
		}
		items.push({
			label: 'Select All',
			accelerator: 'Ctrl+A',
			enabled: true,
			action: () => {
				try {
					cw.focus();
					doc.execCommand('selectAll');
				} catch {
					// Ignore selectAll errors.
				}
			},
		});

		for (const item of items) {
			if (item.label === 'Select All' && menu.childElementCount > 0) {
				const hr = document.createElement('div');
				hr.className = 'g-separator g-separatormenuitem';
				hr.setAttribute('role', 'separator');
				hr.setAttribute('data-vgtk', '');
				menu.appendChild(hr);
			}
			const row = document.createElement('div');
			row.className = 'g-menuitem';
			row.setAttribute('role', 'menuitem');
			row.setAttribute('data-vgtk', '');
			row.tabIndex = -1;
			if (!item.enabled) {
				row.setAttribute('aria-disabled', 'true');
			}

			const labelEl = document.createElement('span');
			labelEl.className = 'g-label';
			labelEl.setAttribute('data-vgtk', '');
			labelEl.textContent = item.label;
			row.appendChild(labelEl);

			if (item.accelerator) {
				const accelEl = document.createElement('span');
				accelEl.className = 'g-accelerator';
				accelEl.textContent = item.accelerator;
				row.appendChild(accelEl);
			}

			if (item.enabled) {
				const rowIndex = selectableRows.length;
				selectableRows.push(row);
				row.addEventListener('pointerenter', () => {
					selectRow(rowIndex);
				});
				row.addEventListener('pointerleave', () => {
					if (selectedIdx === rowIndex) selectRow(-1);
				});
				row.addEventListener('click', (ev) => {
					ev.stopPropagation();
					close();
					item.action();
				});
			}
			menu.appendChild(row);
		}

		document.body.appendChild(surface);
		const vw = window.innerWidth || 1024;
		const vh = window.innerHeight || 768;
		const rect = menu.getBoundingClientRect();
		const menuW = rect.width || 160;
		const menuH = rect.height || 120;
		let left = x;
		if (left + menuW > vw - 4) left = x - menuW;
		left = Math.max(4, Math.min(left, vw - menuW - 4));
		let top = y;
		if (top + menuH > vh - 4) top = y - menuH;
		top = Math.max(4, Math.min(top, vh - menuH - 4));
		surface.style.left = `${Math.round(left)}px`;
		surface.style.top = `${Math.round(top)}px`;

		const attachFrameDismiss = (fdoc: Document): void => {
			const onFrameDown = () => close();
			const onFrameKey = (ev: KeyboardEvent) => {
				if (ev.key === 'Escape') close();
			};
			fdoc.addEventListener('pointerdown', onFrameDown, true);
			fdoc.addEventListener('mousedown', onFrameDown, true);
			fdoc.addEventListener('keydown', onFrameKey, true);
			frameCleanups.push(() => {
				try {
					fdoc.removeEventListener('pointerdown', onFrameDown, true);
					fdoc.removeEventListener('mousedown', onFrameDown, true);
					fdoc.removeEventListener('keydown', onFrameKey, true);
				} catch {
					// Frame may have navigated or detached.
				}
			});
		};
		for (const iframe of document.querySelectorAll('iframe')) {
			try {
				if (iframe.contentDocument) attachFrameDismiss(iframe.contentDocument);
			} catch {
				// Cross-origin iframe; window blur handles click-back dismissal.
			}
		}

		window.setTimeout(() => {
			if (closed) return;
			window.addEventListener('pointerdown', onOutside, true);
			window.addEventListener('mousedown', onOutside, true);
			window.addEventListener('contextmenu', onOutside, true);
			window.addEventListener('keydown', onKey, true);
			window.addEventListener('blur', close);
			window.addEventListener('resize', close);
		}, 0);
	}

	private bindContextMenuInFrame(frame: HTMLIFrameElement): void {
		this.currentContextMenuCleanup?.();
		this.currentContextMenuCleanup = null;

		let activeCleanup: (() => void) | null = null;

		const attachToDocument = (): void => {
			activeCleanup?.();
			activeCleanup = null;
			let doc: Document | null = null;
			let cw: (Window & typeof globalThis) | null = null;
			try {
				doc = frame.contentDocument;
				cw = frame.contentWindow as (Window & typeof globalThis) | null;
			} catch {
				return;
			}
			if (!doc || !cw) return;

			const updateSharedCursor = (ev: MouseEvent): void => {
				const frameRect = frame.getBoundingClientRect();
				(globalThis as unknown as { __voLastCursorPoint?: { x: number; y: number } }).__voLastCursorPoint = {
					x: Math.round(frameRect.left + ev.clientX),
					y: Math.round(frameRect.top + ev.clientY),
				};
			};

			const onContextMenu = (event: MouseEvent): void => {
				event.preventDefault();
				if (this.destroyed) return;

				const frameRect = frame.getBoundingClientRect();
				const viewportX = Math.round(frameRect.left + event.clientX);
				const viewportY = Math.round(frameRect.top + event.clientY);
				(globalThis as unknown as { __voLastCursorPoint?: { x: number; y: number } }).__voLastCursorPoint = {
					x: viewportX,
					y: viewportY,
				};
				const x = Math.round(event.clientX);
				const y = Math.round(event.clientY);

				const targetEl =
					event.target instanceof cw!.Element
						? event.target
						: event.target instanceof cw!.Node
							? (event.target as Node).parentElement
							: null;

				const anchor = targetEl?.closest('a[href]') as HTMLAnchorElement | null;
				const linkURL = anchor?.href || '';

				let srcURL = '';
				let mediaType: 'none' | 'image' | 'audio' | 'video' | 'canvas' = 'none';
				if (targetEl) {
					const tag = targetEl.tagName.toLowerCase();
					if (tag === 'img') {
						mediaType = 'image';
						srcURL = (targetEl as HTMLImageElement).src || '';
					} else if (tag === 'video') {
						mediaType = 'video';
						srcURL = (targetEl as HTMLVideoElement).currentSrc || (targetEl as HTMLVideoElement).src || '';
					} else if (tag === 'audio') {
						mediaType = 'audio';
						srcURL = (targetEl as HTMLAudioElement).currentSrc || (targetEl as HTMLAudioElement).src || '';
					} else if (tag === 'canvas') {
						mediaType = 'canvas';
					}
				}

				const tagLower = targetEl?.tagName.toLowerCase() ?? '';
				const isEditable = Boolean(
					targetEl &&
						(tagLower === 'textarea' ||
							(tagLower === 'input' &&
								!['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image'].includes(
									((targetEl as HTMLInputElement).type || 'text').toLowerCase()
								)) ||
							(targetEl as HTMLElement).isContentEditable)
				);

				const selectionText = cw?.getSelection?.()?.toString() ?? '';
				const hasSelection = selectionText.length > 0;

				const params = {
					x,
					y,
					linkURL,
					srcURL,
					pageURL: this.currentUrl,
					selectionText,
					isEditable,
					mediaType,
					editFlags: {
						canCut: isEditable && hasSelection,
						canCopy: hasSelection,
						canPaste: isEditable,
						canSelectAll: true,
						canUndo: isEditable,
						canRedo: isEditable,
					},
				};

				let menuPrevented = false;
				this.webContents.emit(
					'context-menu',
					{
						preventDefault() {
							menuPrevented = true;
						},
					},
					params
				);
				const popupOpened = Boolean(
					typeof document !== 'undefined' &&
						document.querySelector('[data-vo-electron-menu], .vo-electron-menu')
				);
				if (!menuPrevented && !popupOpened && (isEditable || hasSelection)) {
					this.showFallbackEditContextMenu(viewportX, viewportY, cw!, doc!, isEditable, selectionText);
				}
			};

			const shouldBlockBrowserShortcut = (event: KeyboardEvent): boolean => {
				const key = event.key;
				if (!key) return false;
				if (key === 'F1' || key === 'F3' || key === 'F5') {
					return !event.altKey;
				}
				const mod = event.ctrlKey || event.metaKey;
				if (!mod || event.altKey) return false;
				const lower = key.toLowerCase();
				// Keep standard clipboard and edit defaults (Ctrl+C/V/X/A/Z/Y) intact in text inputs.
				if (lower === 'c' || lower === 'v' || lower === 'x' || lower === 'a' || lower === 'z' || lower === 'y') {
					return false;
				}
				if (event.shiftKey) {
					return lower === 'p' || lower === 'f' || lower === 's';
				}
				return (
					lower === 's' ||
					lower === 'o' ||
					lower === 'p' ||
					lower === 'f' ||
					lower === 'g' ||
					lower === 'h' ||
					lower === 'k' ||
					lower === 'l'
				);
			};

			// Bubble-phase listener without stopPropagation: the IDE's own keybinding handlers
			// run first with defaultPrevented === false, and this blocks the host browser's
			// Save Page / Print / Open / Find dialogs afterward.
			const onBubbleKeyDown = (event: KeyboardEvent): void => {
				if (!event.defaultPrevented && shouldBlockBrowserShortcut(event)) {
					event.preventDefault();
				}
			};
			const rebindBubbleKeyDown = (): void => {
				try {
					cw?.removeEventListener('keydown', onBubbleKeyDown, false);
					cw?.addEventListener('keydown', onBubbleKeyDown, false);
				} catch {
					// Ignore if iframe navigated away.
				}
			};
			rebindBubbleKeyDown();
			const rebindTimer = window.setTimeout(rebindBubbleKeyDown, 1500);

			doc.addEventListener('pointermove', updateSharedCursor, { passive: true });
			doc.addEventListener('mousedown', updateSharedCursor, { passive: true });
			doc.addEventListener('contextmenu', onContextMenu);
			activeCleanup = () => {
				window.clearTimeout(rebindTimer);
				try {
					cw?.removeEventListener('keydown', onBubbleKeyDown, false);
					doc?.removeEventListener('pointermove', updateSharedCursor);
					doc?.removeEventListener('mousedown', updateSharedCursor);
					doc?.removeEventListener('contextmenu', onContextMenu);
				} catch {
					// Ignore teardown errors if the iframe navigated away.
				}
			};
		};

		frame.addEventListener('load', attachToDocument);
		try {
			if (frame.contentDocument?.readyState === 'complete') {
				attachToDocument();
			}
		} catch {
			// Cross-origin frame.
		}

		this.currentContextMenuCleanup = () => {
			frame.removeEventListener?.('load', attachToDocument);
			activeCleanup?.();
			activeCleanup = null;
		};
	}

	public async loadURL(url: string, _options?: unknown): Promise<void> {
		if (this.destroyed) return;
		this.cleanupProxiedWebview();
		const api = this.requireApi();
		this.currentUrl = url;
		this.webContents.emit('did-start-loading');

		if (/^https?:\/\//i.test(url) && !this.asar && this.appId !== 'vesktop') {
			if (this.desktopWindow) {
				this.closeWindowForReplacement();
			}
			const fallbackTitle =
				this.title && this.title.trim() && this.title !== 'Electron'
					? this.title
					: this.appId
						? this.appId.charAt(0).toUpperCase() + this.appId.slice(1)
						: new URL(url).hostname;
			const win = api.openWebApp(fallbackTitle, url, this.icon, this.bounds.width, this.bounds.height);
			this.desktopWindow = win;
			this.desktopWindowKind = 'webapp';
			const webAppFrame = win.content?.querySelector?.('iframe') as HTMLIFrameElement | null;
			if (webAppFrame) {
				this.currentIframe = webAppFrame;
				this.bindFramelessDragInFrame(webAppFrame);
				this.bindContextMenuInFrame(webAppFrame);
				const attachWebAppBridge = (): void => {
					try {
						if (webAppFrame.contentWindow) installIdeWebviewBridge(webAppFrame.contentWindow);
					} catch {
						// Ignore cross-origin frames.
					}
				};
				webAppFrame.addEventListener?.('load', attachWebAppBridge);
				attachWebAppBridge();
			}
			this.visible = true;
			this.focused = true;
			this.applyWindowStyle(win);
			this.watchExternalWindow(win);
			this.emit('ready-to-show');
			this.webContents.emit('dom-ready');
			this.webContents.emit('did-finish-load');
			this.webContents.emit('did-stop-loading');
			return;
		}

		if (url.startsWith('file://')) {
			const filePath = decodeURIComponent(new URL(url).pathname);
			await this.loadFile(filePath);
			return;
		}

		// Map schemes backed by a same-origin Service Worker (such as vscode-file://)
		// to a real same-origin iframe URL with synchronous preload injection via ?vibeosPreload=<token>.
		const sameOriginIframeUrl = this.resolveSameOriginIframeUrl(url);
		if (sameOriginIframeUrl) {
			const token = this.registerPreloadToken();
			let frameUrl = sameOriginIframeUrl;
			if (token) {
				const hashIdx = frameUrl.indexOf('#');
				const basePart = hashIdx === -1 ? frameUrl : frameUrl.slice(0, hashIdx);
				const hashPart = hashIdx === -1 ? '' : frameUrl.slice(hashIdx);
				const sep = basePart.includes('?') ? '&' : '?';
				frameUrl = `${basePart}${sep}vibeosPreload=${encodeURIComponent(token)}${hashPart}`;
			}
			this.mountView((container) => {
				const frame = document.createElement('iframe');
				frame.src = frameUrl;
				frame.title = this.title;
				frame.setAttribute?.('allow', 'clipboard-read; clipboard-write');
				frame.style.width = '100%';
				frame.style.height = '100%';
				frame.style.border = '0';
				frame.style.display = 'block';
				if (this.transparent) {
					frame.style.backgroundColor = 'transparent';
					frame.setAttribute?.('allowtransparency', 'true');
				} else if (this.backgroundColor) {
					frame.style.backgroundColor = this.backgroundColor;
				}
				let spaFallbackRetried = false;
				frame.addEventListener?.('load', () => {
					// Guard against SPA fallback serving vibeOS index.html inside the app iframe
					// when the app Service Worker did not intercept the navigation.
					try {
						const doc = frame.contentDocument;
						const loadedVibeos =
							Boolean(doc?.querySelector('#vibeos-desktop, .vo-desktop, .xfce4-panel, #desktop')) ||
							/\bvibeOS\b/i.test(doc?.title || '');
						const swAppMatch = sameOriginIframeUrl.match(/^(\/electron-apps\/[^/]+\/app\/)/);
						if (loadedVibeos && swAppMatch) {
							const swScope = swAppMatch[1];
							frame.src = 'about:blank';
							if (!spaFallbackRetried && 'serviceWorker' in navigator) {
								spaFallbackRetried = true;
								void navigator.serviceWorker
									.register(`${swScope}sw.js`, {
										scope: swScope,
										updateViaCache: 'none',
									})
									.then((reg) => {
										const w = reg.installing ?? reg.waiting ?? reg.active;
										if (!w || w.state === 'activated') return;
										return new Promise<void>((resolve) => {
											const t = window.setTimeout(resolve, 4000);
											w.addEventListener('statechange', () => {
												if (w.state === 'activated' || w.state === 'redundant') {
													window.clearTimeout(t);
													resolve();
												}
											});
										});
									})
									.catch(() => {})
									.finally(() => {
										if (!this.destroyed && frame.isConnected) {
											frame.src = frameUrl;
										}
									});
								return;
							}
							frame.srcdoc =
								'<!doctype html><html><body style="margin:0;padding:24px;background:#1e1e1e;color:#d4d4d4;font:14px/1.5 system-ui,sans-serif">' +
								'<h3 style="margin:0 0 8px;color:#fff">Visual Studio Code Service Worker unavailable</h3>' +
								'<p style="margin:0">Reload vibeOS with a normal refresh (not hard refresh) so the VS Code Service Worker can serve the workbench.</p></body></html>';
							return;
						}
					} catch {
						// Ignore cross-origin frames.
					}
					try {
						if (frame.contentWindow) installIdeWebviewBridge(frame.contentWindow);
					} catch {
						// Ignore cross-origin frames.
					}
					void import('../vgtk/platform/xdgPortal')
						.then((portal) => {
							try {
								if (frame.contentWindow) portal.installPortalFileInputHooks(frame.contentWindow);
							} catch {
								// Ignore cross-origin frames.
							}
						})
						.catch(() => {});
					this.webContents.emit('dom-ready');
					this.webContents.emit('did-finish-load');
					this.webContents.emit('did-stop-loading');
				});
				this.currentIframe = frame;
				container.replaceChildren(frame);
				this.bindFramelessDragInFrame(frame);
				this.bindContextMenuInFrame(frame);
			});
			return;
		}

		// Custom Electron protocol schemes (e.g. vesktop://static/views/first-launch.html,
		// vscode-file://vscode-app/out/vs/code/electron-browser/workbench/workbench.html)
		// resolve against files inside the mounted ASAR archive or registered protocol handlers.
		const customProtoMatch = url.match(/^([a-z][a-z0-9+.-]*):\/\/(.+)$/i);
		if (customProtoMatch && this.asar) {
			const relPath = decodeURIComponent(customProtoMatch[2].split('?')[0].split('#')[0]).replace(/^\/+/, '');
			if (this.asar.exists(relPath)) {
				const rawHtml = this.asar.readText(relPath);
				const inlined = await resolveAsarHtmlAssets(rawHtml, relPath, this.asar, this.protocolResolver);
				await this.loadHTML(inlined);
				return;
			}
			if (this.protocolResolver) {
				const resolved = await this.protocolResolver(url);
				if (resolved) {
					const rawHtml = new TextDecoder('utf-8').decode(resolved.bytes);
					const inlined = await resolveAsarHtmlAssets(rawHtml, relPath, this.asar, this.protocolResolver);
					await this.loadHTML(inlined);
					return;
				}
			}
			const fallbackResolved = resolveFallbackCustomSchemeInAsar(url, this.asar, this.appPath);
			if (fallbackResolved) {
				const rawHtml = new TextDecoder('utf-8').decode(fallbackResolved.bytes);
				const inlined = await resolveAsarHtmlAssets(rawHtml, relPath, this.asar, this.protocolResolver);
				await this.loadHTML(inlined);
				return;
			}
		}

		this.mountView((container) => {
			const frame = document.createElement('iframe');
			const isExternalHttp =
				/^https?:\/\//i.test(url) &&
				(typeof window === 'undefined' || !url.startsWith(window.location.origin));
			const mountProxied = (
				globalThis as unknown as {
					__vibeosMountProxiedWebview?: (
						iframe: HTMLIFrameElement,
						targetUrl: string,
						isActive: () => boolean
					) => Promise<() => void>;
				}
			).__vibeosMountProxiedWebview;
			if (!isExternalHttp || typeof mountProxied !== 'function') {
				frame.src = url;
			}
			frame.title = this.title;
			frame.style.width = '100%';
			frame.style.height = '100%';
			frame.style.border = '0';
			frame.style.display = 'block';
			if (this.transparent) {
				frame.style.backgroundColor = 'transparent';
				frame.setAttribute('allowtransparency', 'true');
			} else if (this.backgroundColor) {
				frame.style.backgroundColor = this.backgroundColor;
			}
			frame.addEventListener?.('load', () => {
				try {
					if (frame.contentWindow) installIdeWebviewBridge(frame.contentWindow);
				} catch {
					// Ignore cross-origin frames.
				}
			});
			if (isExternalHttp && typeof mountProxied === 'function') {
				let alive = true;
				this.currentProxyCleanup = () => {
					alive = false;
				};
				void Promise.resolve(mountProxied(frame, url, () => alive && !this.isDestroyed()))
					.then((teardown) => {
						if (!alive || this.isDestroyed()) {
							if (typeof teardown === 'function') {
								try {
									teardown();
								} catch {
									// Ignore teardown errors after navigation or close.
								}
							}
							return;
						}
						this.currentProxyCleanup = () => {
							alive = false;
							if (typeof teardown === 'function') {
								teardown();
							}
						};
					})
					.catch(() => {
						if (alive && !this.isDestroyed() && !frame.src) frame.src = url;
					});
			}
			this.currentIframe = frame;
			container.replaceChildren(frame);
			this.bindFramelessDragInFrame(frame);
			this.bindContextMenuInFrame(frame);
		});
		this.webContents.emit('dom-ready');
		this.webContents.emit('did-finish-load');
		this.webContents.emit('did-stop-loading');
	}

	public async loadFile(filePath: string, _options?: unknown): Promise<void> {
		if (this.destroyed) return;
		const norm = normalizePosixPath(filePath);
		this.currentUrl = `file://${norm}`;

		if (this.asar) {
			let rel = norm.replace(/^\/+/, '');
			if (this.appPath && norm.startsWith(`${this.appPath}/`)) {
				rel = norm.slice(this.appPath.length + 1);
			}
			if (this.asar.exists(rel)) {
				const rawHtml = this.asar.readText(rel);
				const inlined = await resolveAsarHtmlAssets(rawHtml, rel, this.asar, this.protocolResolver);
				await this.loadHTML(inlined);
				return;
			}
		}

		await this.loadHTML(`<!doctype html><html><body style="background:#1e1f22;color:#dbdee1;font-family:sans-serif;padding:16px"><h3>${this.title}</h3><p>Loaded ${norm}</p></body></html>`);
	}

	public async loadHTML(html: string): Promise<void> {
		if (this.destroyed) return;
		this.cleanupProxiedWebview();
		if (!this.currentUrl) this.currentUrl = 'about:srcdoc';
		const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
		if (titleMatch?.[1]?.trim()) {
			this.setTitle(titleMatch[1].trim());
		}
		const preparedHtml = this.prepareHtmlWithPreload(html);
		this.webContents.emit('did-start-loading');
		this.mountView((container) => {
			const frame = document.createElement('iframe');
			frame.srcdoc = preparedHtml;
			frame.title = this.title;
			frame.style.width = '100%';
			frame.style.height = '100%';
			frame.style.border = '0';
			frame.style.display = 'block';
			if (this.transparent) {
				frame.style.backgroundColor = 'transparent';
				frame.setAttribute('allowtransparency', 'true');
			} else if (this.backgroundColor) {
				frame.style.backgroundColor = this.backgroundColor;
			}
			frame.addEventListener?.('load', () => {
				try {
					if (frame.contentWindow) installIdeWebviewBridge(frame.contentWindow);
				} catch {
					// Ignore cross-origin frames.
				}
				try {
					const cw = frame.contentWindow as (Window & { console?: Console }) | null;
					if (!cw?.console) return;
					const levels: Array<['log' | 'info' | 'warn' | 'error', number]> = [
						['log', 0],
						['info', 1],
						['warn', 2],
						['error', 3],
					];
					for (const [method, level] of levels) {
						const orig = cw.console[method]?.bind(cw.console);
						cw.console[method] = (...args: unknown[]) => {
							orig?.(...args);
							const msg = args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
							this.webContents.emit('console-message', {}, level, msg, 0, this.currentUrl);
						};
					}
				} catch {
					// Ignore cross-origin frame console wrapping errors.
				}
			});
			this.currentIframe = frame;
			container.replaceChildren(frame);
			this.bindFramelessDragInFrame(frame);
			this.bindContextMenuInFrame(frame);
		});
		this.webContents.emit('dom-ready');
		this.webContents.emit('did-finish-load');
		this.webContents.emit('did-stop-loading');
	}

	// Lazily mount a no-iframe <stomp-viewport> inside this BrowserWindow with automatic
	// freeze on minimize/hide and deterministic dispose on window close.
	public async mountStompViewport(
		options?: import('../runtime/stompRealmAdapter').StompViewportOptions,
	): Promise<import('../runtime/stompRealmAdapter').StompViewportHandle> {
		if (this.destroyed) {
			throw new Error('Cannot mount StompViewport on a destroyed BrowserWindow');
		}
		if (this.activeStompViewport) {
			this.activeStompViewport.dispose();
			this.activeStompViewport = null;
		}
		const { default: adapter } = await import('../runtime/stompRealmAdapter');
		let containerEl: HTMLElement | null = null;
		this.mountView((container) => {
			containerEl = container;
			return () => {
				if (this.activeStompViewport) {
					this.activeStompViewport.dispose();
					this.activeStompViewport = null;
				}
			};
		});
		if (!containerEl) {
			throw new Error('BrowserWindow failed to provide a content container for StompViewport');
		}
		const handle = await adapter.mountStompViewport(
			containerEl as unknown as import('../runtime/stompRealmAdapter').StompViewportElementLike,
			options,
		);
		handle.bindWindowLifecycle(this);
		this.activeStompViewport = handle;
		return handle;
	}

	public mountView(renderFn: BrowserWindowRenderFn): DesktopWindow {
		if (this.destroyed) {
			throw new Error('Cannot mount view on a destroyed BrowserWindow');
		}
		const api = this.requireApi();

		// Reuse existing view DesktopWindow in place to avoid close/reopen flicker.
		if (this.desktopWindow && this.desktopWindowKind === 'view') {
			try {
				this.currentViewCleanup?.();
			} catch {
				// Ignore cleanup errors from previous view.
			}
			this.currentViewCleanup = null;
			this.desktopWindow.setTitle(this.title);
			this.desktopWindow.content.style.overflow = 'hidden';
			this.applyWindowStyle(this.desktopWindow);
			const nextCleanup = renderFn(this.desktopWindow.content, this.desktopWindow);
			this.currentViewCleanup = typeof nextCleanup === 'function' ? nextCleanup : null;
			this.emit('ready-to-show');
			return this.desktopWindow;
		}

		if (this.desktopWindow) {
			this.closeWindowForReplacement();
		}

		const frameless = this.isFrameless();
		const useCenter = this.shouldCenter || !this.hasExplicitPosition;
		const windowSpec: WindowSpec & { skipTaskbar?: boolean } = {
			title: this.title,
			appId: this.appId,
			icon: this.icon,
			width: this.bounds.width,
			height: this.bounds.height,
			minWidth: this.minWidth,
			minHeight: this.minHeight,
			resizable: this.resizable,
			...(frameless ? { frameless: true } : {}),
			...(useCenter ? { position: 'center' as const } : { x: this.bounds.x, y: this.bounds.y }),
			...(this.skipTaskbar ? { skipTaskbar: true } : {}),
			render: (desktopWin) => {
				this.desktopWindow = desktopWin;
				this.desktopWindowKind = 'view';
				this.focused = this.visible;
				this.bindWindowStateSync(desktopWin);
				desktopWin.content.style.overflow = 'hidden';
				this.applyWindowStyle(desktopWin);
				const cleanup = renderFn(desktopWin.content, desktopWin);
				this.currentViewCleanup = typeof cleanup === 'function' ? cleanup : null;
				this.emit('ready-to-show');
				return () => {
					try {
						this.currentDragCleanup?.();
						this.currentDragCleanup = null;
						this.currentViewCleanup?.();
					} finally {
						this.currentViewCleanup = null;
						if (!this.replacingWindow) {
							this.handleClosed();
						}
					}
				};
			},
		};

		const win = api.openWindow(windowSpec);

		this.desktopWindow = win;
		this.desktopWindowKind = 'view';
		return win;
	}

	public setTitle(title: string): void {
		this.title = title;
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.setTitle(title);
		}
	}

	public getTitle(): string {
		return this.title;
	}

	public setIcon(icon: string | { toDataURL?(): string }): void {
		const resolved = resolveIconOption(icon, this.icon, this.asar);
		this.icon = resolved;
		if (this.desktopWindow && resolved && !this.destroyed) {
			this.desktopWindow.setIcon(resolved);
		}
	}

	public setMenuBarVisibility(visible: boolean): void {
		this.menuBarVisible = Boolean(visible);
	}

	public isMenuBarVisible(): boolean {
		return this.menuBarVisible;
	}

	public setAutoHideMenuBar(hide: boolean): void {
		this.autoHideMenuBar = Boolean(hide);
	}

	public isMenuBarAutoHide(): boolean {
		return this.autoHideMenuBar;
	}

	public setMenu(menu: unknown): void {
		this.windowMenu = menu ?? null;
	}

	public removeMenu(): void {
		this.windowMenu = null;
	}

	public show(): void {
		if (this.destroyed) return;
		this.visible = true;
		if (!this.desktopWindow) {
			this.mountView(() => {});
		}
		if (this.desktopWindow) {
			this.desktopWindow.element.style.display = '';
		}
		this.emit('show');
		this.focus();
	}

	public showInactive(): void {
		if (this.destroyed) return;
		this.visible = true;
		if (this.desktopWindow) {
			this.desktopWindow.element.style.display = '';
		}
		this.emit('show');
	}

	public hide(): void {
		if (this.destroyed) return;
		this.visible = false;
		this.focused = false;
		if (this.desktopWindow) {
			this.desktopWindow.element.style.display = 'none';
		}
		this.emit('hide');
	}

	public focus(): void {
		if (this.destroyed || !this.desktopWindow) return;
		this.focused = true;
		this.desktopWindow.focus();
		this.emit('focus');
	}

	public blur(): void {
		if (this.destroyed) return;
		this.focused = false;
		this.emit('blur');
	}

	public minimize(): void {
		if (this.destroyed || !this.desktopWindow || !this.minimizable) return;
		this.minimized = true;
		this.desktopWindow.minimize();
		this.emit('minimize');
	}

	public maximize(): void {
		if (this.destroyed || !this.desktopWindow || !this.maximizable) return;
		if (!this.desktopWindow.isMaximized()) {
			this.desktopWindow.toggleMaximize();
		}
		if (!this.lastSyncedMaximized) {
			this.lastSyncedMaximized = true;
			this.emit('maximize');
		}
	}

	public unmaximize(): void {
		if (this.destroyed || !this.desktopWindow) return;
		if (this.desktopWindow.isMaximized()) {
			this.desktopWindow.toggleMaximize();
		}
		if (this.lastSyncedMaximized) {
			this.lastSyncedMaximized = false;
			this.emit('unmaximize');
		}
	}

	public restore(): void {
		if (this.destroyed) return;
		this.minimized = false;
		const desktopWindow = this.desktopWindow as (DesktopWindow & { restore?: () => void }) | null;
		if (desktopWindow && typeof desktopWindow.restore === 'function') {
			desktopWindow.restore();
		}
		this.show();
		this.emit('restore');
	}

	public isMaximized(): boolean {
		return this.desktopWindow?.isMaximized() ?? false;
	}

	public isMinimized(): boolean {
		return this.minimized;
	}

	public isVisible(): boolean {
		return this.visible && !this.destroyed;
	}

	public isFocused(): boolean {
		return this.focused && !this.destroyed;
	}

	public isFullScreen(): boolean {
		return this.fullScreen;
	}

	public isSimpleFullScreen(): boolean {
		return this.fullScreen;
	}

	public setSimpleFullScreen(flag: boolean): void {
		this.setFullScreen(flag);
	}

	public setFullScreen(flag: boolean): void {
		const next = Boolean(flag);
		if (this.fullScreen === next) return;
		this.fullScreen = next;
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.element.classList.toggle('vo-xfwm-fullscreen', next);
			if (next && !this.desktopWindow.isMaximized()) {
				this.desktopWindow.toggleMaximize();
			} else if (!next && this.desktopWindow.isMaximized()) {
				this.desktopWindow.toggleMaximize();
			}
		}
		this.emit(this.fullScreen ? 'enter-full-screen' : 'leave-full-screen');
	}

	public getBounds(): BrowserWindowBounds {
		if (this.desktopWindow && !this.destroyed) {
			const el = this.desktopWindow.element;
			if (el.offsetWidth > 0 && el.offsetHeight > 0) {
				this.bounds = {
					x: el.offsetLeft,
					y: el.offsetTop,
					width: el.offsetWidth,
					height: el.offsetHeight,
				};
			}
		}
		return { ...this.bounds };
	}

	public getContentBounds(): BrowserWindowBounds {
		const b = this.getBounds();
		return {
			x: b.x,
			y: b.y + 30,
			width: b.width,
			height: Math.max(0, b.height - 30),
		};
	}

	public setContentBounds(bounds: Partial<BrowserWindowBounds>): void {
		this.setBounds({
			x: bounds.x,
			y: bounds.y !== undefined ? Math.max(0, bounds.y - 30) : undefined,
			width: bounds.width,
			height: bounds.height !== undefined ? bounds.height + 30 : undefined,
		});
	}

	public getNormalBounds(): BrowserWindowBounds {
		return this.getBounds();
	}

	public getContentSize(): [number, number] {
		const b = this.getContentBounds();
		return [b.width, b.height];
	}

	public setContentSize(width: number, height: number): void {
		this.setSize(width, height + 30);
	}

	public setWindowButtonVisibility(_visible: boolean): void {}

	public setVisibleOnAllWorkspaces(_visible: boolean, _options?: unknown): void {}

	public isVisibleOnAllWorkspaces(): boolean {
		return false;
	}

	private shadowEnabled = true;
	private representedFilename = '';
	private documentEdited = false;
	private focusableFlag = true;
	private trafficLightPos: { x: number; y: number } = { x: 0, y: 0 };

	public setHasShadow(hasShadow: boolean): void {
		this.shadowEnabled = Boolean(hasShadow);
	}

	public hasShadow(): boolean {
		return this.shadowEnabled;
	}

	public invalidateShadow(): void {}

	public setVibrancy(_type: string | null, _options?: unknown): void {}

	public setBackgroundMaterial(_material: string): void {}

	public setRepresentedFilename(filename: string): void {
		this.representedFilename = String(filename || '');
	}

	public getRepresentedFilename(): string {
		return this.representedFilename;
	}

	public setDocumentEdited(edited: boolean): void {
		this.documentEdited = Boolean(edited);
	}

	public isDocumentEdited(): boolean {
		return this.documentEdited;
	}

	public setContentProtection(_enable: boolean): void {}

	public setIgnoreMouseEvents(_ignore: boolean, _options?: unknown): void {}

	public setFocusable(focusable: boolean): void {
		this.focusableFlag = Boolean(focusable);
	}

	public isFocusable(): boolean {
		return this.focusableFlag;
	}

	public setTrafficLightPosition(position: { x: number; y: number }): void {
		if (position && typeof position.x === 'number' && typeof position.y === 'number') {
			this.trafficLightPos = { x: position.x, y: position.y };
		}
	}

	public getTrafficLightPosition(): { x: number; y: number } {
		return { ...this.trafficLightPos };
	}

	public setHiddenInMissionControl(_hidden: boolean): void {}

	public setTouchBar(_touchBar: unknown): void {}

	public setAccentColor(_accentColor: boolean | string): void {}

	public readonly contentView = {
		children: [] as unknown[],
		addChildView: (view: unknown, index?: number): void => {
			if (typeof index === 'number') {
				this.contentView.children.splice(index, 0, view);
			} else {
				this.contentView.children.push(view);
			}
		},
		removeChildView: (view: unknown): void => {
			const idx = this.contentView.children.indexOf(view);
			if (idx !== -1) this.contentView.children.splice(idx, 1);
		},
		setBounds: (): void => undefined,
		getBounds: (): BrowserWindowBounds => this.getContentBounds(),
	};

	public setBounds(bounds: Partial<BrowserWindowBounds>): void {
		this.bounds = {
			x: bounds.x ?? this.bounds.x,
			y: bounds.y ?? this.bounds.y,
			width: bounds.width ?? this.bounds.width,
			height: bounds.height ?? this.bounds.height,
		};
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.setBounds(this.bounds.x, this.bounds.y, this.bounds.width, this.bounds.height);
		}
	}

	public getSize(): [number, number] {
		const b = this.getBounds();
		return [b.width, b.height];
	}

	public setSize(width: number, height: number): void {
		this.bounds.width = width;
		this.bounds.height = height;
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.setSize(width, height);
		}
	}

	public getPosition(): [number, number] {
		const b = this.getBounds();
		return [b.x, b.y];
	}

	public setPosition(x: number, y: number): void {
		this.bounds.x = x;
		this.bounds.y = y;
		this.hasExplicitPosition = true;
		this.shouldCenter = false;
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.setBounds(this.bounds.x, this.bounds.y, this.bounds.width, this.bounds.height);
		}
	}

	public center(): void {
		this.shouldCenter = true;
		if (this.desktopWindow && !this.destroyed && typeof window !== 'undefined') {
			const el = this.desktopWindow.element;
			const w = el.offsetWidth || this.bounds.width;
			const h = el.offsetHeight || this.bounds.height;
			const x = Math.max(0, Math.round((window.innerWidth - w) / 2));
			const y = Math.max(0, Math.round((window.innerHeight - h) / 2));
			this.bounds.x = x;
			this.bounds.y = y;
			this.desktopWindow.setBounds(x, y, w, h);
		}
	}

	public setMinimumSize(width: number, height: number): void {
		this.minWidth = width;
		this.minHeight = height;
	}

	public getMinimumSize(): [number, number] {
		return [this.minWidth ?? 0, this.minHeight ?? 0];
	}

	public setMaximumSize(width: number, height: number): void {
		this.maxWidth = width;
		this.maxHeight = height;
	}

	public getMaximumSize(): [number, number] {
		return [this.maxWidth ?? 0, this.maxHeight ?? 0];
	}

	public setResizable(resizable: boolean): void {
		this.resizable = Boolean(resizable);
	}

	public isResizable(): boolean {
		return this.resizable;
	}

	public setMinimizable(minimizable: boolean): void {
		this.minimizable = Boolean(minimizable);
	}

	public isMinimizable(): boolean {
		return this.minimizable;
	}

	public setMaximizable(maximizable: boolean): void {
		this.maximizable = Boolean(maximizable);
	}

	public isMaximizable(): boolean {
		return this.maximizable;
	}

	public setClosable(closable: boolean): void {
		this.closable = Boolean(closable);
	}

	public isClosable(): boolean {
		return this.closable;
	}

	public setOpacity(opacity: number): void {
		const clamped = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1;
		this.opacity = clamped;
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.element.style.opacity = clamped < 1 ? String(clamped) : '';
		}
	}

	public getOpacity(): number {
		return this.opacity;
	}

	public setAlwaysOnTop(flag: boolean, _level?: string, _relativeLevel?: number): void {
		this.alwaysOnTop = Boolean(flag);
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.setKeepAbove(this.alwaysOnTop);
		}
	}

	public isAlwaysOnTop(): boolean {
		return this.alwaysOnTop;
	}

	public setBackgroundColor(color: string): void {
		this.backgroundColor = color;
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.content.style.backgroundColor = color;
			if (this.isHostWindowFrameless(this.desktopWindow) && !this.transparent) {
				this.desktopWindow.element.style.background = color;
			}
		}
	}

	public setSkipTaskbar(skip: boolean): void {
		this.skipTaskbar = Boolean(skip);
		if (this.desktopWindow && !this.destroyed) {
			if (this.skipTaskbar) {
				this.desktopWindow.element.dataset.gtkSkipTaskbar = 'true';
				this.desktopWindow.element.dataset.skipTaskbar = 'true';
			} else {
				delete this.desktopWindow.element.dataset.gtkSkipTaskbar;
				delete this.desktopWindow.element.dataset.skipTaskbar;
			}
		}
	}

	public flashFrame(flag: boolean): void {
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.element.classList.toggle('vo-window-urgent', Boolean(flag));
		}
	}

	public setProgressBar(progress: number, _options?: unknown): void {
		this.progressBar = Number.isFinite(progress) ? progress : -1;
		if (this.desktopWindow && !this.destroyed) {
			if (this.progressBar >= 0) {
				this.desktopWindow.element.dataset.progressBar = String(Math.min(1, this.progressBar));
			} else {
				delete this.desktopWindow.element.dataset.progressBar;
			}
		}
	}

	public setOverlayIcon(_overlay: unknown, _description?: string): void {}

	public setTitleBarOverlay(_options: Record<string, unknown>): void {}

	public getNativeWindowHandle(): BufferShim {
		const buf = BufferShim.alloc(8);
		const desktopWithHwnd = this.desktopWindow as (DesktopWindow & { win32Hwnd?: number }) | null;
		const datasetHwndRaw = desktopWithHwnd?.element?.dataset?.win32Hwnd;
		const parsedDatasetHwnd = datasetHwndRaw ? Number(datasetHwndRaw) : NaN;
		const boundHwnd =
			this.win32Hwnd ??
			(typeof desktopWithHwnd?.win32Hwnd === 'number' && desktopWithHwnd.win32Hwnd > 0
				? desktopWithHwnd.win32Hwnd
				: Number.isFinite(parsedDatasetHwnd) && parsedDatasetHwnd > 0
					? parsedDatasetHwnd
					: null);
		const hwndValue = boundHwnd !== null ? boundHwnd >>> 0 : (0x00010000 | (this.id & 0xffff)) >>> 0;
		buf.writeUInt32LE(hwndValue, 0);
		return buf;
	}

	public close(): void {
		if (this.destroyed || !this.closable) return;
		let prevented = false;
		this.emit('close', {
			preventDefault: () => {
				prevented = true;
			},
		});
		if (prevented) return;
		const win = this.desktopWindow;
		if (win) {
			win.close();
		}
		this.handleClosed();
	}

	public destroy(): void {
		if (this.destroyed) return;
		const win = this.desktopWindow;
		if (win) {
			win.close();
		}
		this.handleClosed();
	}

	public isDestroyed(): boolean {
		return this.destroyed;
	}

	public getWindowOpenHandler(): ((details: { url: string }) => { action: 'allow' | 'deny' }) | null {
		return this.windowOpenHandler;
	}
}
