// Electron-compatible BrowserWindow and WebContents backed by vibeOS DesktopAPI.
import type { DesktopAPI, DesktopWindow } from '../dom/types';
import type { AsarArchive } from './asar';
import { emitDefaultIpcToRenderer, type IpcBus } from './ipc';
import { EventEmitterShim } from './nodeShims';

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
		registerFileProtocol(scheme: string, handler: unknown): void;
		registerStringProtocol(scheme: string, handler: unknown): void;
		unhandle(scheme: string): void;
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
	minWidth?: number;
	minHeight?: number;
	icon?: string | { toDataURL?(): string };
	appId?: string;
	backgroundColor?: string;
	resizable?: boolean;
	show?: boolean;
	frame?: boolean;
	transparent?: boolean;
	autoHideMenuBar?: boolean;
	webPreferences?: WebPreferences;
	api?: DesktopAPI;
	ipcBus?: IpcBus;
	asar?: AsarArchive;
	appPath?: string;
	defaultIcon?: string;
	session?: ElectronSessionLike;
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

function resolveIconOption(icon: string | { toDataURL?(): string } | undefined, fallback?: string): string | undefined {
	if (!icon) return fallback;
	if (typeof icon === 'string') {
		if (/^(https?:\/\/|data:|blob:|\/tango\/|\/stomp-bookmarks\/|\/electron-apps\/)/i.test(icon)) {
			return icon;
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

function inlineAsarHtmlAssets(html: string, relHtmlPath: string, asar: AsarArchive): string {
	const baseDir = dirnamePosix(relHtmlPath);
	const resolveRel = (href: string): string | null => {
		if (!href || /^(https?:|data:|blob:|javascript:|#)/i.test(href)) return null;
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

export class BrowserWindow extends EventEmitterShim {
	public readonly id: number;
	private api: DesktopAPI | null;
	private ipcBus: IpcBus | null;
	private asar: AsarArchive | null;
	private appPath: string | null;
	private desktopWindow: DesktopWindow | null = null;
	private currentIframe: HTMLIFrameElement | null = null;
	private title: string;
	private bounds: BrowserWindowBounds;
	private minWidth: number | undefined;
	private minHeight: number | undefined;
	private icon: string | undefined;
	private appId: string | undefined;
	private backgroundColor: string | undefined;
	private resizable: boolean;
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
	private audioMutedState = false;
	private userAgent: string;
	private disconnectObserver: (() => void) | null = null;
	private windowOpenHandler: ((details: { url: string }) => { action: 'allow' | 'deny' }) | null = null;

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
		this.title = options.title ?? 'Electron';
		this.bounds = {
			x: options.x ?? 80,
			y: options.y ?? 48,
			width: options.width ?? 960,
			height: options.height ?? 640,
		};
		this.minWidth = options.minWidth;
		this.minHeight = options.minHeight;
		this.icon = resolveIconOption(options.icon, options.defaultIcon);
		this.appId = options.appId;
		this.backgroundColor = options.backgroundColor;
		this.resizable = options.resizable ?? true;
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
				if (self.ipcBus) {
					self.ipcBus.emitToRenderer(channel, ...args);
				} else {
					emitDefaultIpcToRenderer(channel, ...args);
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

	private handleClosed(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.visible = false;
		this.focused = false;
		this.disconnectObserver?.();
		this.disconnectObserver = null;
		this.desktopWindow = null;
		this.currentIframe = null;
		activeWindows.delete(this);
		this.webContents.emit('destroyed');
		this.emit('closed');
		this.removeAllListeners();
		this.webContents.removeAllListeners();
	}

	private watchExternalWindow(win: DesktopWindow): void {
		this.disconnectObserver?.();
		this.disconnectObserver = null;
		const root = win.element;
		const parent = root.parentNode;
		if (!parent || typeof MutationObserver === 'undefined') return;
		const observer = new MutationObserver(() => {
			if (!root.isConnected) {
				this.handleClosed();
			}
		});
		observer.observe(parent, { childList: true });
		this.disconnectObserver = () => observer.disconnect();
	}

	private applyWindowStyle(win: DesktopWindow): void {
		if (this.backgroundColor) {
			win.content.style.backgroundColor = this.backgroundColor;
		}
		if (this.appId) {
			win.setAppId(this.appId);
		}
	}

	public async loadURL(url: string, _options?: unknown): Promise<void> {
		if (this.destroyed) return;
		const api = this.requireApi();
		this.currentUrl = url;
		this.webContents.emit('did-start-loading');

		if (this.desktopWindow) {
			this.disconnectObserver?.();
			this.disconnectObserver = null;
			this.desktopWindow.close();
			this.desktopWindow = null;
		}

		if (/^https?:\/\//i.test(url)) {
			const win = api.openWebApp(this.title, url, this.icon, this.bounds.width, this.bounds.height);
			this.desktopWindow = win;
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

		// Custom Electron protocol schemes (e.g. vesktop://static/views/first-launch.html)
		// resolve directly against files inside the mounted ASAR archive.
		const customProtoMatch = url.match(/^[a-z][a-z0-9+.-]*:\/\/(.+)$/i);
		if (customProtoMatch && this.asar) {
			const relPath = decodeURIComponent(customProtoMatch[1].split('?')[0].split('#')[0]).replace(/^\/+/, '');
			if (this.asar.exists(relPath)) {
				const rawHtml = this.asar.readText(relPath);
				const inlined = inlineAsarHtmlAssets(rawHtml, relPath, this.asar);
				await this.loadHTML(inlined);
				return;
			}
		}

		this.mountView((container) => {
			const frame = document.createElement('iframe');
			frame.src = url;
			frame.title = this.title;
			frame.style.width = '100%';
			frame.style.height = '100%';
			frame.style.border = '0';
			frame.style.display = 'block';
			if (this.backgroundColor) {
				frame.style.backgroundColor = this.backgroundColor;
			}
			this.currentIframe = frame;
			container.replaceChildren(frame);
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
				const inlined = inlineAsarHtmlAssets(rawHtml, rel, this.asar);
				await this.loadHTML(inlined);
				return;
			}
		}

		await this.loadHTML(`<!doctype html><html><body style="background:#1e1f22;color:#dbdee1;font-family:sans-serif;padding:16px"><h3>${this.title}</h3><p>Loaded ${norm}</p></body></html>`);
	}

	public async loadHTML(html: string): Promise<void> {
		if (this.destroyed) return;
		if (!this.currentUrl) this.currentUrl = 'about:srcdoc';
		const titleMatch = html.match(/<title>([^<]+)<\/title>/i);
		if (titleMatch?.[1]?.trim()) {
			this.setTitle(titleMatch[1].trim());
		}
		this.webContents.emit('did-start-loading');
		this.mountView((container) => {
			const frame = document.createElement('iframe');
			frame.srcdoc = html;
			frame.title = this.title;
			frame.style.width = '100%';
			frame.style.height = '100%';
			frame.style.border = '0';
			frame.style.display = 'block';
			if (this.backgroundColor) {
				frame.style.backgroundColor = this.backgroundColor;
			}
			frame.addEventListener?.('load', () => {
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
		});
		this.webContents.emit('dom-ready');
		this.webContents.emit('did-finish-load');
		this.webContents.emit('did-stop-loading');
	}

	public mountView(renderFn: BrowserWindowRenderFn): DesktopWindow {
		if (this.destroyed) {
			throw new Error('Cannot mount view on a destroyed BrowserWindow');
		}
		const api = this.requireApi();

		if (this.desktopWindow) {
			this.disconnectObserver?.();
			this.disconnectObserver = null;
			this.desktopWindow.close();
			this.desktopWindow = null;
		}

		let userCleanup: void | (() => void);
		const win = api.openWindow({
			title: this.title,
			appId: this.appId,
			icon: this.icon,
			width: this.bounds.width,
			height: this.bounds.height,
			minWidth: this.minWidth,
			minHeight: this.minHeight,
			resizable: this.resizable,
			render: (desktopWin) => {
				this.desktopWindow = desktopWin;
				this.visible = true;
				this.focused = true;
				if (this.backgroundColor) {
					desktopWin.content.style.backgroundColor = this.backgroundColor;
				}
				desktopWin.content.style.overflow = 'hidden';
				userCleanup = renderFn(desktopWin.content, desktopWin);
				this.emit('ready-to-show');
				return () => {
					try {
						if (typeof userCleanup === 'function') userCleanup();
					} finally {
						this.handleClosed();
					}
				};
			},
		});

		this.desktopWindow = win;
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
		const resolved = resolveIconOption(icon, this.icon);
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

	public setMenu(_menu: unknown): void {}

	public removeMenu(): void {}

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
		if (this.destroyed || !this.desktopWindow) return;
		this.minimized = true;
		this.desktopWindow.minimize();
		this.emit('minimize');
	}

	public maximize(): void {
		if (this.destroyed || !this.desktopWindow) return;
		if (!this.desktopWindow.isMaximized()) {
			this.desktopWindow.toggleMaximize();
		}
		this.emit('maximize');
	}

	public unmaximize(): void {
		if (this.destroyed || !this.desktopWindow) return;
		if (this.desktopWindow.isMaximized()) {
			this.desktopWindow.toggleMaximize();
		}
		this.emit('unmaximize');
	}

	public restore(): void {
		if (this.destroyed) return;
		this.minimized = false;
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

	public setFullScreen(flag: boolean): void {
		this.fullScreen = Boolean(flag);
		this.emit(this.fullScreen ? 'enter-full-screen' : 'leave-full-screen');
	}

	public getBounds(): BrowserWindowBounds {
		return { ...this.bounds };
	}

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
		return [this.bounds.width, this.bounds.height];
	}

	public setSize(width: number, height: number): void {
		this.bounds.width = width;
		this.bounds.height = height;
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.setSize(width, height);
		}
	}

	public getPosition(): [number, number] {
		return [this.bounds.x, this.bounds.y];
	}

	public setPosition(x: number, y: number): void {
		this.bounds.x = x;
		this.bounds.y = y;
		if (this.desktopWindow && !this.destroyed) {
			this.desktopWindow.setBounds(this.bounds.x, this.bounds.y, this.bounds.width, this.bounds.height);
		}
	}

	public center(): void {}

	public setMinimumSize(width: number, height: number): void {
		this.minWidth = width;
		this.minHeight = height;
	}

	public setMaximumSize(_width: number, _height: number): void {}

	public setResizable(resizable: boolean): void {
		this.resizable = Boolean(resizable);
	}

	public setAlwaysOnTop(flag: boolean): void {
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
		}
	}

	public setSkipTaskbar(_skip: boolean): void {}

	public flashFrame(_flag: boolean): void {}

	public setProgressBar(_progress: number): void {}

	public setOverlayIcon(_overlay: unknown, _description?: string): void {}

	public close(): void {
		if (this.destroyed) return;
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
