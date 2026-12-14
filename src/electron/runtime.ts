// Electron-compatible application runtime for executing real ASAR Electron apps in vibeOS.
import type { DesktopAPI } from '../dom/types';
import type { AsarArchive } from './asar';
import {
	BrowserWindow,
	type BrowserWindowOptions,
	type ElectronProtocolResolver,
	type ElectronSessionLike,
	type WebContents,
} from './browserWindow';
import {
	contextBridge,
	createIpcBus,
	type ContextBridge,
	type IpcMain,
	type IpcMainEvent,
	type IpcMainListener,
	type IpcRenderer,
} from './ipc';
import { BufferShim, EventEmitterShim, type FsShim } from './nodeShims';
import { wispFetch } from './wispNet';
import type { FileChooserFilter } from '../vgtk/platform/choosers';

type XdgPortalModule = typeof import('../vgtk/platform/xdgPortal');
let xdgPortalPromise: Promise<XdgPortalModule> | null = null;
function loadXdgPortal(): Promise<XdgPortalModule> {
	if (!xdgPortalPromise) {
		xdgPortalPromise = import('../vgtk/platform/xdgPortal');
	}
	return xdgPortalPromise;
}

export type ElectronAppPathName =
	| 'home'
	| 'appData'
	| 'userData'
	| 'sessionData'
	| 'temp'
	| 'exe'
	| 'module'
	| 'desktop'
	| 'documents'
	| 'downloads'
	| 'music'
	| 'pictures'
	| 'videos'
	| 'recent'
	| 'logs'
	| 'crashDumps'
	| 'cache'
	| (string & {});

export interface ElectronCommandLine {
	appendSwitch(name: string, value?: string): void;
	removeSwitch(name: string): void;
	appendArgument(value: string): void;
	getSwitchValue(name: string): string;
	hasSwitch(name: string): boolean;
}

export interface ElectronDock {
	bounce(type?: 'critical' | 'informational'): number;
	cancelBounce(id: number): void;
	downloadFinished(filePath: string): void;
	setBadge(text: string): void;
	getBadge(): string;
	hide(): void;
	show(): Promise<void>;
	isVisible(): boolean;
	setMenu(menu: unknown): void;
	getMenu(): unknown;
	setIcon(image: unknown): void;
}

export interface ElectronApp extends EventEmitterShim {
	name: string;
	badgeCount: number;
	readonly version: string;
	readonly isPackaged: boolean;
	readonly commandLine: ElectronCommandLine;
	readonly dock: ElectronDock;
	getName(): string;
	setName(name: string): void;
	getVersion(): string;
	getAppPath(): string;
	getPath(name: ElectronAppPathName): string;
	setPath(name: ElectronAppPathName, value: string): void;
	getLocale(): string;
	getSystemLocale(): string;
	getPreferredSystemLanguages(): string[];
	getAppMetrics(): unknown[];
	getGPUInfo(infoType: string): Promise<Record<string, unknown>>;
	getGPUFeatureStatus(): Record<string, string>;
	getLoginItemSettings(options?: unknown): { openAtLogin: boolean; openAsHidden: boolean };
	setLoginItemSettings(settings: Record<string, unknown>): void;
	requestSingleInstanceLock(additionalData?: unknown): boolean;
	releaseSingleInstanceLock(): void;
	hasSingleInstanceLock(): boolean;
	setAppUserModelId(id: string): void;
	setAsDefaultProtocolClient(protocol: string, path?: string, args?: string[]): boolean;
	isDefaultProtocolClient(protocol: string): boolean;
	removeAsDefaultProtocolClient(protocol: string): boolean;
	setBadgeCount(count: number): boolean;
	getBadgeCount(): number;
	disableHardwareAcceleration(): void;
	enableSandbox(): void;
	setAppLogsPath(path?: string): void;
	configureHostResolver(options: Record<string, unknown>): Promise<void>;
	isUnityRunning(): boolean;
	isAccessibilitySupportEnabled(): boolean;
	setAccessibilitySupportEnabled(enabled: boolean): void;
	whenReady(): Promise<void>;
	isReady(): boolean;
	quit(): void;
	exit(exitCode?: number): void;
	relaunch(options?: unknown): void;
	hide(): void;
	show(): void;
	focus(options?: unknown): void;
}

export interface ElectronNativeImage {
	isEmpty(): boolean;
	getSize(): { width: number; height: number };
	getAspectRatio(): number;
	toDataURL(): string;
	toPNG(): BufferShim;
	toJPEG(quality: number): BufferShim;
	resize(options: { width?: number; height?: number }): ElectronNativeImage;
	crop(rect: { x: number; y: number; width: number; height: number }): ElectronNativeImage;
	setTemplateImage(option: boolean): void;
	isTemplateImage(): boolean;
}

export interface ElectronShell {
	openExternal(url: string): Promise<void>;
	openPath(path: string): Promise<string>;
	showItemInFolder(fullPath: string): void;
	trashItem(path: string): Promise<void>;
	beep(): void;
}

export interface ElectronClipboard {
	readText(type?: string): string;
	writeText(text: string, type?: string): void;
	readHTML(type?: string): string;
	writeHTML(markup: string, type?: string): void;
	readImage(type?: string): ElectronNativeImage;
	writeImage(image: ElectronNativeImage, type?: string): void;
	readFindText(): string;
	writeFindText(text: string): void;
	readBuffer(format: string): Uint8Array;
	writeBuffer(format: string, buffer: Uint8Array, type?: string): void;
	has(format: string, type?: string): boolean;
	availableFormats(type?: string): string[];
	clear(type?: string): void;
}

export interface UtilityProcessHandle extends EventEmitterShim {
	pid: number;
	stdout?: EventEmitterShim | null;
	stderr?: EventEmitterShim | null;
	postMessage(message: unknown, transfer?: unknown[]): void;
	kill(): boolean;
}

export type UtilityProcessForkHandler = (
	modulePath: string,
	args: string[],
	options: Record<string, unknown>,
	pid: number
) => UtilityProcessHandle | null;

const utilityProcessHandlers = new Set<UtilityProcessForkHandler>();

export function registerUtilityProcessHandler(handler: UtilityProcessForkHandler): () => void {
	utilityProcessHandlers.add(handler);
	return () => {
		utilityProcessHandlers.delete(handler);
	};
}

export interface ElectronNativeTheme extends EventEmitterShim {
	readonly shouldUseDarkColors: boolean;
	readonly shouldUseHighContrastColors: boolean;
	readonly shouldUseInvertedColorScheme: boolean;
	themeSource: 'system' | 'light' | 'dark';
}

export interface ElectronDisplay {
	id: number;
	bounds: { x: number; y: number; width: number; height: number };
	workArea: { x: number; y: number; width: number; height: number };
	size: { width: number; height: number };
	workAreaSize: { width: number; height: number };
	scaleFactor: number;
	rotation: number;
	internal: boolean;
}

export interface ElectronCookie {
	name: string;
	value: string;
	domain?: string;
	path?: string;
	secure?: boolean;
	httpOnly?: boolean;
	expirationDate?: number;
	url?: string;
}

export interface ElectronSession extends ElectronSessionLike {
	webRequest: ElectronSessionLike['webRequest'] & {
		onCompleted(filterOrListener: unknown, listener?: unknown): void;
		onErrorOccurred(filterOrListener: unknown, listener?: unknown): void;
		onResponseStarted(filterOrListener: unknown, listener?: unknown): void;
		onSendHeaders(filterOrListener: unknown, listener?: unknown): void;
	};
	cookies: EventEmitterShim & {
		get(filter?: Record<string, unknown>): Promise<ElectronCookie[]>;
		set(details: ElectronCookie): Promise<void>;
		remove(url: string, name: string): Promise<void>;
		flushStore(): Promise<void>;
	};
	clearStorageData(options?: unknown): Promise<void>;
	clearHostResolverCache(): Promise<void>;
	clearAuthCache(): Promise<void>;
	setPreloads(preloads: string[]): void;
	getPreloads(): string[];
	setProxy(config: unknown): Promise<void>;
	resolveProxy(url: string): Promise<string>;
	resolveProxyURL?(url: string): Promise<string>;
	setSpellCheckerEnabled(enable: boolean): void;
	isSpellCheckerEnabled(): boolean;
}

export interface ElectronNetClientRequest extends EventEmitterShim {
	chunkedEncoding: boolean;
	setHeader(name: string, value: string): void;
	getHeader(name: string): string | undefined;
	removeHeader(name: string): void;
	write(chunk: unknown, encoding?: string, cb?: () => void): boolean;
	end(chunk?: unknown, encoding?: string, cb?: () => void): this;
	abort(): void;
	followRedirect(): void;
}

export interface ElectronRuntimeMeta {
	appId?: string;
	name?: string;
	version?: string;
	appPath?: string;
	icon?: string;
	platform?: 'linux' | 'win32';
	asar?: AsarArchive;
	fs?: FsShim;
	deferReady?: boolean;
	resolveSchemeToIframeUrl?: (url: string) => string | null;
}

export interface ElectronMenuInstance {
	items: Record<string, unknown>[];
	popup(options?: { window?: unknown; x?: number; y?: number; positioningItem?: number; callback?: () => void }): void;
	closePopup(): void;
	append(item: Record<string, unknown>): void;
	insert(pos: number, item: Record<string, unknown>): void;
	getMenuItemById(id: string): Record<string, unknown> | null;
}

export interface ElectronAppRuntime {
	app: ElectronApp;
	BrowserWindow: typeof BrowserWindow;
	BaseWindow: typeof BrowserWindow;
	BrowserView: new (options?: BrowserWindowOptions) => {
		webContents: WebContents;
		setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
		getBounds(): { x: number; y: number; width: number; height: number };
		setAutoResize(options: Record<string, boolean>): void;
		setBackgroundColor(color: string): void;
	};
	WebContentsView: new (options?: BrowserWindowOptions) => {
		webContents: WebContents;
		setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
		getBounds(): { x: number; y: number; width: number; height: number };
		addChildView(view: unknown): void;
		removeChildView(view: unknown): void;
		setBackgroundColor(color: string): void;
	};
	View: new () => {
		children: unknown[];
		addChildView(view: unknown, index?: number): void;
		removeChildView(view: unknown): void;
		setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
		getBounds(): { x: number; y: number; width: number; height: number };
		setBackgroundColor(color: string): void;
		setVisible(visible: boolean): void;
		getVisible(): boolean;
	};
	ipcMain: IpcMain;
	ipcRenderer: IpcRenderer;
	contextBridge: ContextBridge;
	session: {
		defaultSession: ElectronSession;
		fromPartition(partition: string, options?: unknown): ElectronSession;
	};
	protocol: {
		handle(scheme: string, handler: unknown): void;
		unhandle(scheme: string): void;
		isProtocolHandled(scheme: string): boolean;
		registerSchemesAsPrivileged(customSchemes: unknown[]): void;
		registerFileProtocol(scheme: string, handler: unknown): boolean;
		registerStringProtocol(scheme: string, handler: unknown): boolean;
		registerStreamProtocol(scheme: string, handler: unknown): boolean;
		registerHttpProtocol(scheme: string, handler: unknown): boolean;
		registerBufferProtocol(scheme: string, handler: unknown): boolean;
		unregisterProtocol(scheme: string): boolean;
		isProtocolRegistered(scheme: string): boolean;
		interceptFileProtocol(scheme: string, handler: unknown): boolean;
		interceptBufferProtocol(scheme: string, handler: unknown): boolean;
		interceptHttpProtocol(scheme: string, handler: unknown): boolean;
		interceptStringProtocol(scheme: string, handler: unknown): boolean;
		interceptStreamProtocol(scheme: string, handler: unknown): boolean;
		uninterceptProtocol(scheme: string): boolean;
		isProtocolIntercepted(scheme: string): boolean;
	};
	Menu: {
		new (): ElectronMenuInstance;
		buildFromTemplate(template: unknown[]): ElectronMenuInstance;
		setApplicationMenu(menu: unknown): void;
		getApplicationMenu(): unknown;
	};
	MenuItem: new (options?: Record<string, unknown>) => Record<string, unknown>;
	Tray: new (image: unknown) => EventEmitterShim & {
		setToolTip(tip: string): void;
		setContextMenu(menu: unknown): void;
		setImage(image: unknown): void;
		setTitle(title: string): void;
		popUpContextMenu(menu?: unknown, position?: { x: number; y: number }): void;
		closeContextMenu(): void;
		getBounds(): { x: number; y: number; width: number; height: number };
		destroy(): void;
		isDestroyed(): boolean;
	};
	screen: EventEmitterShim & {
		getPrimaryDisplay(): ElectronDisplay;
		getAllDisplays(): ElectronDisplay[];
		getDisplayMatching(rect: { x: number; y: number; width: number; height: number }): ElectronDisplay;
		getDisplayNearestPoint(point: { x: number; y: number }): ElectronDisplay;
		getCursorScreenPoint(): { x: number; y: number };
	};
	nativeTheme: ElectronNativeTheme;
	nativeImage: {
		createEmpty(): ElectronNativeImage;
		createFromBuffer(buffer: Uint8Array, options?: { width?: number; height?: number }): ElectronNativeImage;
		createFromDataURL(dataUrl: string): ElectronNativeImage;
		createFromPath(imagePath: string): ElectronNativeImage;
	};
	shell: ElectronShell;
	clipboard: ElectronClipboard;
	dialog: {
		showMessageBox(winOrOpts: unknown, opts?: unknown): Promise<{ response: number; checkboxChecked: boolean }>;
		showMessageBoxSync(winOrOpts: unknown, opts?: unknown): number;
		showOpenDialog(winOrOpts: unknown, opts?: unknown): Promise<{ canceled: boolean; filePaths: string[] }>;
		showOpenDialogSync(winOrOpts: unknown, opts?: unknown): string[] | undefined;
		showSaveDialog(winOrOpts: unknown, opts?: unknown): Promise<{ canceled: boolean; filePath?: string }>;
		showSaveDialogSync(winOrOpts: unknown, opts?: unknown): string | undefined;
		showErrorBox(title: string, content: string): void;
	};
	net: {
		fetch: typeof fetch;
		request(options: string | Record<string, unknown>): ElectronNetClientRequest;
		isOnline(): boolean;
		readonly online: boolean;
		resolveHost(host: string): Promise<{ endpoints: Array<{ address: string; family: string }> }>;
	};
	autoUpdater: EventEmitterShim & {
		setFeedURL(options: unknown): void;
		getFeedURL(): string;
		checkForUpdates(): void;
		quitAndInstall(): void;
	};
	powerMonitor: EventEmitterShim & {
		getSystemIdleState(idleThreshold: number): 'active' | 'idle' | 'locked' | 'unknown';
		getSystemIdleTime(): number;
		isOnBatteryPower(): boolean;
		getCurrentThermalState(): string;
	};
	powerSaveBlocker: {
		start(type: string): number;
		stop(id: number): void;
		isStarted(id: number): boolean;
	};
	desktopCapturer: {
		getSources(options?: unknown): Promise<unknown[]>;
	};
	systemPreferences: EventEmitterShim & {
		isTrustedAccessibilityClient(prompt?: boolean): boolean;
		getMediaAccessStatus(mediaType: string): string;
		askForMediaAccess(mediaType: string): Promise<boolean>;
		getAccentColor(): string;
		isDarkMode(): boolean;
		getColor(color: string): string;
		getAnimationSettings(): {
			shouldRenderRichAnimation: boolean;
			scrollAnimationsEnabledBySystem: boolean;
			prefersReducedMotion: boolean;
		};
	};
	globalShortcut: {
		register(accelerator: string, callback: () => void): boolean;
		registerAll(accelerators: string[], callback: () => void): void;
		isRegistered(accelerator: string): boolean;
		unregister(accelerator: string): void;
		unregisterAll(): void;
	};
	safeStorage: {
		isEncryptionAvailable(): boolean;
		encryptString(plainText: string): BufferShim;
		decryptString(encrypted: Uint8Array): string;
		getSelectedStorageBackend(): string;
	};
	Notification: (new (options?: Record<string, unknown>) => EventEmitterShim & {
		show(): void;
		close(): void;
	}) & { isSupported(): boolean };
	MessageChannelMain: new () => {
		port1: EventEmitterShim & { postMessage(message: unknown, transfer?: unknown[]): void; start(): void; close(): void };
		port2: EventEmitterShim & { postMessage(message: unknown, transfer?: unknown[]): void; start(): void; close(): void };
	};
	utilityProcess: {
		fork(modulePath: string, args?: string[], options?: Record<string, unknown>): EventEmitterShim & {
			pid: number;
			postMessage(message: unknown, transfer?: unknown[]): void;
			kill(): boolean;
		};
	};
	webFrame: {
		setZoomFactor(factor: number): void;
		getZoomFactor(): number;
		setZoomLevel(level: number): void;
		getZoomLevel(): number;
		setVisualZoomLevelLimits(min: number, max: number): Promise<void>;
		insertCSS(css: string): string;
		executeJavaScript(code: string): Promise<unknown>;
	};
	webContents: {
		getAllWebContents(): WebContents[];
		getFocusedWebContents(): WebContents | null;
		fromId(id: number): WebContents | undefined;
		fromDevToolsTargetId(targetId: string): WebContents | undefined;
	};
	webUtils: {
		getPathForFile(file: { name?: string; path?: string }): string;
	};
	contentTracing: {
		getCategories(): Promise<string[]>;
		startRecording(options: unknown): Promise<void>;
		stopRecording(resultFilePath?: string): Promise<string>;
		getTraceBufferUsage(): Promise<{ percentage: number; value: number }>;
	};
	crashReporter: {
		start(options: Record<string, unknown>): void;
		getLastCrashReport(): null;
		getUploadedReports(): unknown[];
		getUploadToServer(): boolean;
		setUploadToServer(uploadToServer: boolean): void;
		addExtraParameter(key: string, value: string): void;
		removeExtraParameter(key: string): void;
		getParameters(): Record<string, string>;
	};
	readonly _ownedWindows: Set<BrowserWindow>;
	_triggerReady(): void;
	_resolveProtocolUrl: ElectronProtocolResolver;
}

let clipboardFallback = '';
let clipboardHtmlFallback = '';
let clipboardImageFallback: ElectronNativeImage | null = null;
let activePopupEl: HTMLElement | null = null;
let activePopupCleanup: (() => void) | null = null;

function closeActivePopupMenu(): void {
	if (activePopupCleanup) {
		const cleanup = activePopupCleanup;
		activePopupCleanup = null;
		cleanup();
	}
	if (activePopupEl) {
		activePopupEl.remove();
		activePopupEl = null;
	}
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
	if (
		bytes.byteLength >= 24 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[12] === 0x49 &&
		bytes[13] === 0x48 &&
		bytes[14] === 0x44 &&
		bytes[15] === 0x52
	) {
		const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const width = view.getUint32(16, false);
		const height = view.getUint32(20, false);
		if (width > 0 && height > 0) {
			return { width, height };
		}
	}
	return null;
}

function makeNativeImage(
	bytes: Uint8Array | null,
	mime = 'image/png',
	explicitSize?: { width?: number; height?: number }
): ElectronNativeImage {
	const buf = bytes ? BufferShim.from(bytes) : BufferShim.alloc(0);
	const pngDims = buf.byteLength > 0 ? parsePngDimensions(buf) : null;
	const width = explicitSize?.width ?? pngDims?.width ?? (buf.byteLength > 0 ? 64 : 0);
	const height = explicitSize?.height ?? pngDims?.height ?? (buf.byteLength > 0 ? 64 : 0);
	let template = false;

	const img: ElectronNativeImage = {
		isEmpty: () => buf.byteLength === 0,
		getSize: () => ({ width, height }),
		getAspectRatio: () => (height > 0 ? width / height : 1),
		toDataURL: () => (buf.byteLength > 0 ? `data:${mime};base64,${buf.toString('base64')}` : 'data:,'),
		toPNG: () => buf,
		toJPEG: () => buf,
		resize: (options: { width?: number; height?: number }) =>
			makeNativeImage(buf.byteLength > 0 ? buf : null, mime, {
				width: options.width ?? width,
				height: options.height ?? height,
			}),
		crop: (rect: { x: number; y: number; width: number; height: number }) =>
			makeNativeImage(buf.byteLength > 0 ? buf : null, mime, {
				width: rect.width,
				height: rect.height,
			}),
		setTemplateImage: (option: boolean) => {
			template = Boolean(option);
		},
		isTemplateImage: () => template,
	};
	return img;
}

function guessAsarMimeType(pathOrUrl: string): string {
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

function createSession(protocolBridge?: ElectronSessionLike['protocol']): ElectronSession {
	let userAgent =
		typeof navigator !== 'undefined' && navigator.userAgent
			? navigator.userAgent
			: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36';
	let preloads: string[] = [];
	let spellCheckerEnabled = true;
	const cookieStore: ElectronCookie[] = [];

	return {
		webRequest: {
			onBeforeSendHeaders: () => undefined,
			onHeadersReceived: () => undefined,
			onBeforeRequest: () => undefined,
			onCompleted: () => undefined,
			onErrorOccurred: () => undefined,
			onResponseStarted: () => undefined,
			onSendHeaders: () => undefined,
		},
		setPermissionRequestHandler: () => undefined,
		setPermissionCheckHandler: () => undefined,
		setDisplayMediaRequestHandler: () => undefined,
		setSpellCheckerLanguages: () => undefined,
		setSpellCheckerEnabled: (enable: boolean) => {
			spellCheckerEnabled = Boolean(enable);
		},
		isSpellCheckerEnabled: () => spellCheckerEnabled,
		setUserAgent: (ua: string) => {
			userAgent = ua;
		},
		getUserAgent: () => userAgent,
		setPreloads: (list: string[]) => {
			preloads = Array.isArray(list) ? [...list] : [];
		},
		getPreloads: () => [...preloads],
		setProxy: async () => undefined,
		resolveProxy: async (_url: string) => 'DIRECT',
		resolveProxyURL: async (_url: string) => 'DIRECT',
		clearCache: async () => undefined,
		clearStorageData: async () => undefined,
		clearHostResolverCache: async () => undefined,
		clearAuthCache: async () => undefined,
		cookies: Object.assign(new EventEmitterShim(), {
			get: async (filter?: Record<string, unknown>) => {
				if (!filter) return [...cookieStore];
				return cookieStore.filter((c) => {
					if (filter.name && c.name !== filter.name) return false;
					if (filter.domain && c.domain !== filter.domain) return false;
					if (filter.path && c.path !== filter.path) return false;
					if (filter.url && c.url && !String(filter.url).startsWith(c.url)) return false;
					return true;
				});
			},
			set: async (details: ElectronCookie) => {
				const idx = cookieStore.findIndex(
					(c) => c.name === details.name && c.domain === details.domain && c.path === details.path
				);
				if (idx !== -1) cookieStore[idx] = { ...details };
				else cookieStore.push({ ...details });
			},
			remove: async (url: string, name: string) => {
				for (let i = cookieStore.length - 1; i >= 0; i--) {
					if (cookieStore[i].name === name && (!cookieStore[i].url || cookieStore[i].url === url)) {
						cookieStore.splice(i, 1);
					}
				}
			},
			flushStore: async () => undefined,
		}),
		protocol: protocolBridge ?? {
			handle: () => undefined,
			unhandle: () => undefined,
			isProtocolHandled: () => false,
			registerSchemesAsPrivileged: () => undefined,
			registerFileProtocol: () => true,
			registerStringProtocol: () => true,
			registerStreamProtocol: () => true,
			registerHttpProtocol: () => true,
			registerBufferProtocol: () => true,
			unregisterProtocol: () => true,
			isProtocolRegistered: () => false,
			interceptFileProtocol: () => true,
			interceptBufferProtocol: () => true,
			interceptHttpProtocol: () => true,
			interceptStringProtocol: () => true,
			interceptStreamProtocol: () => true,
			uninterceptProtocol: () => true,
			isProtocolIntercepted: () => false,
		},
	};
}

function isDarkGtkTheme(): boolean {
	try {
		if (typeof document !== 'undefined' && document.documentElement?.dataset?.gtkTheme) {
			const theme = document.documentElement.dataset.gtkTheme.toLowerCase();
			if (theme.includes('light')) return false;
			if (theme.includes('dark') || theme.includes('greybird-dark') || theme.includes('adwaita-dark')) return true;
		}
		if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
			return window.matchMedia('(prefers-color-scheme: dark)').matches;
		}
	} catch {
		// Fall back to dark mode.
	}
	return true;
}

function isWindowsDarkTheme(): boolean {
	try {
		const winTheme = (
			globalThis as unknown as {
				__vibeosWinTheme?: { AppsUseLightTheme?: number | boolean; SystemUsesLightTheme?: number | boolean };
			}
		).__vibeosWinTheme;
		if (winTheme && winTheme.AppsUseLightTheme !== undefined) {
			return !Boolean(winTheme.AppsUseLightTheme);
		}
		if (winTheme && winTheme.SystemUsesLightTheme !== undefined) {
			return !Boolean(winTheme.SystemUsesLightTheme);
		}
		if (typeof document !== 'undefined' && document.documentElement?.dataset?.winAppsUseLightTheme !== undefined) {
			const raw = document.documentElement.dataset.winAppsUseLightTheme.toLowerCase();
			return raw === '0' || raw === 'false' || raw === 'dark';
		}
	} catch {
		// Fall back to host preference.
	}
	return isDarkGtkTheme();
}

function notifySystrayChanged(): void {
	if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
		window.dispatchEvent(new CustomEvent('vibeos:systray-changed'));
	}
}

function findPanelTrayContainer(preferWindowsTaskbar = false): HTMLElement | null {
	if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null;

	if (preferWindowsTaskbar) {
		const winTray = (document.querySelector('[data-win-taskbar-tray="true"], .vbe-tray') as HTMLElement | null);
		if (winTray && winTray.isConnected) {
			return winTray;
		}
	}

	// Prefer the real XFCE Panel Status Tray plugin (SnPluginView) right next to the clock.
	const xfceSystray = document.querySelector('[data-xfce-systray="true"]') as HTMLElement | null;
	if (xfceSystray && xfceSystray.isConnected) {
		return xfceSystray;
	}

	const existing = document.querySelector('.vo-electron-tray') as HTMLElement | null;
	if (existing && existing.isConnected) {
		return existing;
	}

	const panelRight =
		(document.querySelector('.vo-panel-right') as HTMLElement | null) ||
		(document.querySelector('.vo-panel') as HTMLElement | null);

	if (!panelRight) return null;

	const container = document.createElement('div');
	container.className = 'vo-electron-tray';
	container.setAttribute('role', 'group');
	container.setAttribute('aria-label', 'Application tray icons');
	container.style.display = 'inline-flex';
	container.style.alignItems = 'center';
	container.style.gap = '2px';
	container.style.padding = '0 4px';
	container.style.height = '100%';
	container.style.flexShrink = '0';
	container.style.position = 'relative';
	container.style.zIndex = '2';

	const clock = panelRight.querySelector('.panel-clock-button, .vo-clock, time, .vo-panel-clock');
	let insertBeforeNode: Node | null = clock;
	while (insertBeforeNode && insertBeforeNode.parentNode && insertBeforeNode.parentNode !== panelRight) {
		insertBeforeNode = insertBeforeNode.parentNode;
	}
	if (insertBeforeNode && insertBeforeNode.parentNode === panelRight) {
		panelRight.insertBefore(container, insertBeforeNode);
	} else {
		panelRight.appendChild(container);
	}
	return container;
}

const DEFAULT_TRAY_ICON_DATA_URL =
	'data:image/svg+xml;utf8,' +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
			'<rect x="2" y="2" width="12" height="12" rx="3" fill="#5294e2"/>' +
			'<circle cx="8" cy="8" r="3" fill="#ffffff"/>' +
			'</svg>'
	);

export function createElectronRuntime(api: DesktopAPI, meta: ElectronRuntimeMeta = {}): ElectronAppRuntime {
	if (typeof document !== 'undefined') {
		void loadXdgPortal().then(portal => {
			portal.registerPortalDesktopApi(api);
			if (typeof window !== 'undefined') {
				portal.installPortalFileInputHooks(window);
			}
		}).catch(() => {});
	}
	let appName = meta.name || meta.appId || 'vibeOS App';
	const appVersion = meta.version ?? '1.0.0';
	const appSlug =
		meta.appId ??
		(appName
			.toLowerCase()
			.replace(/[^a-z0-9_-]+/g, '-')
			.replace(/^-+|-+$/g, '') ||
			'electron-app');
	const appPath = (meta.appPath ?? `/opt/${appSlug}/resources/app.asar`).replace(/\/+$/, '');
	const ipcBus = createIpcBus();
	const ownedWindows = new Set<BrowserWindow>();
	const ownedTrays = new Set<{ destroy(): void }>();

	const syncMainListeners = new Map<string, Set<IpcMainListener>>();
	const wrappedIpcMain: IpcMain = {
		handle: (channel, listener) => ipcBus.ipcMain.handle(channel, listener),
		handleOnce: (channel, listener) => ipcBus.ipcMain.handleOnce(channel, listener),
		removeHandler: (channel) => ipcBus.ipcMain.removeHandler(channel),
		on: (channel, listener) => {
			let set = syncMainListeners.get(channel);
			if (!set) {
				set = new Set();
				syncMainListeners.set(channel, set);
			}
			set.add(listener);
			ipcBus.ipcMain.on(channel, listener);
			return wrappedIpcMain;
		},
		once: (channel, listener) => {
			const wrapper: IpcMainListener = (event, ...args) => {
				wrappedIpcMain.off(channel, wrapper);
				listener(event, ...args);
			};
			return wrappedIpcMain.on(channel, wrapper);
		},
		off: (channel, listener) => {
			const set = syncMainListeners.get(channel);
			if (set) {
				set.delete(listener);
				if (set.size === 0) syncMainListeners.delete(channel);
			}
			ipcBus.ipcMain.off(channel, listener);
			return wrappedIpcMain;
		},
		removeListener: (channel, listener) => wrappedIpcMain.off(channel, listener),
		removeAllListeners: (channel) => {
			if (channel === undefined) {
				syncMainListeners.clear();
			} else {
				syncMainListeners.delete(channel);
			}
			ipcBus.ipcMain.removeAllListeners(channel);
			return wrappedIpcMain;
		},
	};

	const sendSync = (channel: string, ...args: unknown[]): unknown => {
		const set = syncMainListeners.get(channel);
		if (!set || set.size === 0) return undefined;
		const event: IpcMainEvent = {
			sender: {
				send: (replyChannel: string, ...replyArgs: unknown[]) => {
					ipcBus.emitToRenderer(replyChannel, ...replyArgs);
				},
			},
			reply: (replyChannel: string, ...replyArgs: unknown[]) => {
				ipcBus.emitToRenderer(replyChannel, ...replyArgs);
			},
			returnValue: undefined,
		};
		for (const listener of [...set]) {
			listener(event, ...args);
		}
		return event.returnValue;
	};

	const protocolHandlers = new Map<
		string,
		{ kind: 'handle' | 'file' | 'string' | 'buffer' | 'http' | 'stream'; handler: unknown }
	>();
	const interceptedProtocols = new Map<
		string,
		{ kind: 'file' | 'string' | 'buffer' | 'http' | 'stream'; handler: unknown }
	>();
	const protocolMod = {
		handle: (scheme: string, handler: unknown) => {
			protocolHandlers.set(scheme.toLowerCase(), { kind: 'handle', handler });
		},
		unhandle: (scheme: string) => {
			protocolHandlers.delete(scheme.toLowerCase());
		},
		isProtocolHandled: (scheme: string) => protocolHandlers.has(scheme.toLowerCase()),
		registerSchemesAsPrivileged: () => undefined,
		registerFileProtocol: (scheme: string, handler: unknown) => {
			protocolHandlers.set(scheme.toLowerCase(), { kind: 'file', handler });
			return true;
		},
		registerStringProtocol: (scheme: string, handler: unknown) => {
			protocolHandlers.set(scheme.toLowerCase(), { kind: 'string', handler });
			return true;
		},
		registerStreamProtocol: (scheme: string, handler: unknown) => {
			protocolHandlers.set(scheme.toLowerCase(), { kind: 'stream', handler });
			return true;
		},
		registerHttpProtocol: (scheme: string, handler: unknown) => {
			protocolHandlers.set(scheme.toLowerCase(), { kind: 'http', handler });
			return true;
		},
		registerBufferProtocol: (scheme: string, handler: unknown) => {
			protocolHandlers.set(scheme.toLowerCase(), { kind: 'buffer', handler });
			return true;
		},
		unregisterProtocol: (scheme: string) => protocolHandlers.delete(scheme.toLowerCase()),
		isProtocolRegistered: (scheme: string) => protocolHandlers.has(scheme.toLowerCase()),
		interceptFileProtocol: (scheme: string, handler: unknown) => {
			interceptedProtocols.set(scheme.toLowerCase(), { kind: 'file', handler });
			return true;
		},
		interceptBufferProtocol: (scheme: string, handler: unknown) => {
			interceptedProtocols.set(scheme.toLowerCase(), { kind: 'buffer', handler });
			return true;
		},
		interceptHttpProtocol: (scheme: string, handler: unknown) => {
			interceptedProtocols.set(scheme.toLowerCase(), { kind: 'http', handler });
			return true;
		},
		interceptStringProtocol: (scheme: string, handler: unknown) => {
			interceptedProtocols.set(scheme.toLowerCase(), { kind: 'string', handler });
			return true;
		},
		interceptStreamProtocol: (scheme: string, handler: unknown) => {
			interceptedProtocols.set(scheme.toLowerCase(), { kind: 'stream', handler });
			return true;
		},
		uninterceptProtocol: (scheme: string) => interceptedProtocols.delete(scheme.toLowerCase()),
		isProtocolIntercepted: (scheme: string) => interceptedProtocols.has(scheme.toLowerCase()),
	};

	const readAsarByAbsOrRel = (filePath: string): { bytes: Uint8Array; mimeType: string } | null => {
		const norm = filePath.replace(/\\/g, '/');
		if (meta.asar) {
			const rel = norm.startsWith(`${appPath}/`) ? norm.slice(appPath.length + 1) : norm.replace(/^\/+/, '');
			if (rel && meta.asar.exists(rel) && meta.asar.stat(rel).isFile()) {
				return {
					bytes: meta.asar.readFile(rel),
					mimeType: guessAsarMimeType(rel),
				};
			}
		}
		if (meta.fs && meta.fs.existsSync(filePath)) {
			try {
				const data = meta.fs.readFileSync(filePath);
				const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
				return { bytes, mimeType: guessAsarMimeType(filePath) };
			} catch {
				// Ignore unreadable files.
			}
		}
		return null;
	};

	const resolveProtocolUrl: ElectronProtocolResolver = async (url: string) => {
		const schemeMatch = url.match(/^([a-z][a-z0-9+.-]*):\/\//i);
		if (!schemeMatch) return null;
		const entry = protocolHandlers.get(schemeMatch[1].toLowerCase());
		if (!entry || typeof entry.handler !== 'function') return null;

		try {
			if (entry.kind === 'handle') {
				const req = {
					url,
					method: 'GET',
					headers: typeof Headers !== 'undefined' ? new Headers() : {},
				};
				const res = await (entry.handler as (request: unknown) => unknown)(req);
				if (res && typeof res === 'object' && 'arrayBuffer' in res) {
					const response = res as Response;
					if (!response.ok) return null;
					const buf = new Uint8Array(await response.arrayBuffer());
					const mimeType = response.headers?.get('content-type') || guessAsarMimeType(url);
					return { bytes: buf, mimeType };
				}
				return null;
			}

			if (entry.kind === 'file') {
				const result = await new Promise<unknown>((resolve) => {
					(entry.handler as (req: unknown, cb: (r: unknown) => void) => void)({ url, method: 'GET' }, resolve);
				});
				const filePath =
					typeof result === 'string'
						? result
						: result && typeof result === 'object' && 'path' in result
							? String((result as { path: unknown }).path)
							: '';
				return filePath ? readAsarByAbsOrRel(filePath) : null;
			}

			if (entry.kind === 'string' || entry.kind === 'buffer') {
				const result = await new Promise<unknown>((resolve) => {
					(entry.handler as (req: unknown, cb: (r: unknown) => void) => void)({ url, method: 'GET' }, resolve);
				});
				if (typeof result === 'string') {
					return {
						bytes: new TextEncoder().encode(result),
						mimeType: guessAsarMimeType(url),
					};
				}
				if (result instanceof Uint8Array) {
					return { bytes: result, mimeType: guessAsarMimeType(url) };
				}
				if (result && typeof result === 'object' && 'data' in result) {
					const rec = result as { data: unknown; mimeType?: string };
					const bytes =
						typeof rec.data === 'string'
							? new TextEncoder().encode(rec.data)
							: rec.data instanceof Uint8Array
								? rec.data
								: null;
					if (bytes) {
						return { bytes, mimeType: rec.mimeType || guessAsarMimeType(url) };
					}
				}
			}
		} catch (err) {
			console.warn(`[electron/protocol] Handler for '${url}' failed:`, err);
		}
		return null;
	};

	const sessionProtocolBridge: ElectronSessionLike['protocol'] = {
		handle: (scheme, handler) => protocolMod.handle(scheme, handler),
		unhandle: (scheme) => protocolMod.unhandle(scheme),
		isProtocolHandled: (scheme) => protocolMod.isProtocolHandled(scheme),
		registerSchemesAsPrivileged: () => protocolMod.registerSchemesAsPrivileged(),
		registerFileProtocol: (scheme, handler) => protocolMod.registerFileProtocol(scheme, handler),
		registerStringProtocol: (scheme, handler) => protocolMod.registerStringProtocol(scheme, handler),
		registerStreamProtocol: (scheme, handler) => protocolMod.registerStreamProtocol(scheme, handler),
		registerHttpProtocol: (scheme, handler) => protocolMod.registerHttpProtocol(scheme, handler),
		registerBufferProtocol: (scheme, handler) => protocolMod.registerBufferProtocol(scheme, handler),
		unregisterProtocol: (scheme) => protocolMod.unregisterProtocol(scheme),
		isProtocolRegistered: (scheme) => protocolMod.isProtocolRegistered(scheme),
		interceptFileProtocol: (scheme, handler) => protocolMod.interceptFileProtocol(scheme, handler),
		interceptBufferProtocol: (scheme, handler) => protocolMod.interceptBufferProtocol(scheme, handler),
		interceptHttpProtocol: (scheme, handler) => protocolMod.interceptHttpProtocol(scheme, handler),
		interceptStringProtocol: (scheme, handler) => protocolMod.interceptStringProtocol(scheme, handler),
		interceptStreamProtocol: (scheme, handler) => protocolMod.interceptStreamProtocol(scheme, handler),
		uninterceptProtocol: (scheme) => protocolMod.uninterceptProtocol(scheme),
		isProtocolIntercepted: (scheme) => protocolMod.isProtocolIntercepted(scheme),
	};

	const defaultSession = createSession(sessionProtocolBridge);
	const partitionSessions = new Map<string, ElectronSession>();
	const sessionMod = {
		defaultSession,
		fromPartition(partition: string): ElectronSession {
			let s = partitionSessions.get(partition);
			if (!s) {
				s = createSession(sessionProtocolBridge);
				partitionSessions.set(partition, s);
			}
			return s;
		},
	};

	const pathOverrides = new Map<string, string>();
	const switches = new Map<string, string>();
	const defaultProtocols = new Set<string>();
	let singleInstanceLockHeld = false;
	let loginItemSettings = { openAtLogin: false, openAsHidden: false };
	let badgeCount = 0;
	let dockBadge = '';
	let dockMenu: unknown = null;
	let dockVisible = true;
	let ready = !meta.deferReady;
	let resolveReady!: () => void;
	const readyPromise = new Promise<void>((resolve) => {
		resolveReady = resolve;
	});
	if (ready) {
		resolveReady();
	}

	const dockStub: ElectronDock = {
		bounce: () => 0,
		cancelBounce: () => undefined,
		downloadFinished: () => undefined,
		setBadge: (text: string) => {
			dockBadge = text;
		},
		getBadge: () => dockBadge,
		hide: () => {
			dockVisible = false;
		},
		show: async () => {
			dockVisible = true;
		},
		isVisible: () => dockVisible,
		setMenu: (menu: unknown) => {
			dockMenu = menu;
		},
		getMenu: () => dockMenu,
		setIcon: () => undefined,
	};

	const runtimeCleanupFns: Array<() => void> = [];
	const isWindowsHost = (): boolean => {
		if (meta.platform === 'win32') return true;
		if (meta.platform === 'linux') return false;
		const g = globalThis as unknown as {
			__vibeosActiveWindowsHost?: unknown;
			process?: { platform?: string; env?: Record<string, string | undefined> };
		};
		if (g.__vibeosActiveWindowsHost) return true;
		if (g.process?.platform === 'win32' || Boolean(g.process?.env?.USERPROFILE)) return true;
		if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
			if (document.querySelector('[data-electron-windows-overlay="true"]')) return true;
		}
		return false;
	};

	const cleanupAppResources = (): void => {
		closeActivePopupMenu();
		for (const tray of [...ownedTrays]) {
			tray.destroy();
		}
		ownedTrays.clear();
		for (const cleanup of runtimeCleanupFns.splice(0, runtimeCleanupFns.length)) {
			try {
				cleanup();
			} catch {
				// Ignore cleanup errors during runtime teardown.
			}
		}
	};

	const appEmitter = new EventEmitterShim();
	const app: ElectronApp = Object.assign(appEmitter, {
		get name(): string {
			return appName;
		},
		set name(val: string) {
			appName = val;
		},
		get badgeCount(): number {
			return badgeCount;
		},
		set badgeCount(val: number) {
			badgeCount = Math.max(0, Number(val) || 0);
		},
		version: appVersion,
		isPackaged: true,
		dock: dockStub,
		commandLine: {
			appendSwitch(name: string, value = ''): void {
				switches.set(name, value);
			},
			removeSwitch(name: string): void {
				switches.delete(name);
			},
			appendArgument(_value: string): void {},
			getSwitchValue(name: string): string {
				return switches.get(name) ?? '';
			},
			hasSwitch(name: string): boolean {
				return switches.has(name);
			},
		},
		getName: () => appName,
		setName: (name: string) => {
			appName = name;
		},
		getVersion: () => appVersion,
		getAppPath: () => appPath,
		getPath: (name: ElectronAppPathName): string => {
			const override = pathOverrides.get(name);
			if (override) return override;
			if (isWindowsHost()) {
				const dynUser =
					(typeof globalThis !== 'undefined' &&
						typeof (globalThis as unknown as { __vibeosVmUsername?: unknown }).__vibeosVmUsername === 'string' &&
						(globalThis as unknown as { __vibeosVmUsername: string }).__vibeosVmUsername.trim()) ||
					'user';
				const winHome = `C:\\Users\\${dynUser}`;
				const winAppData = `${winHome}\\AppData\\Roaming`;
				const winLocalAppData = `${winHome}\\AppData\\Local`;
				switch (name) {
					case 'home':
						return winHome;
					case 'appData':
						return winAppData;
					case 'userData':
					case 'sessionData':
						return `${winAppData}\\${appSlug}`;
					case 'cache':
						return `${winLocalAppData}\\${appSlug}\\Cache`;
					case 'temp':
						return `${winLocalAppData}\\Temp`;
					case 'exe':
					case 'module':
						return `C:\\Program Files\\${appSlug}\\${appSlug}.exe`;
					case 'desktop':
						return `${winHome}\\Desktop`;
					case 'documents':
						return `${winHome}\\Documents`;
					case 'downloads':
						return `${winHome}\\Downloads`;
					case 'music':
						return `${winHome}\\Music`;
					case 'pictures':
						return `${winHome}\\Pictures`;
					case 'videos':
						return `${winHome}\\Videos`;
					case 'recent':
						return `${winAppData}\\Microsoft\\Windows\\Recent`;
					case 'logs':
					case 'crashDumps':
						return `${winAppData}\\${appSlug}\\logs`;
					default:
						return `${winAppData}\\${appSlug}\\${name}`;
				}
			}
			const linuxHome = '/home/user';
			switch (name) {
				case 'home':
					return linuxHome;
				case 'appData':
					return `${linuxHome}/.config`;
				case 'userData':
				case 'sessionData':
					return `${linuxHome}/.config/${appSlug}`;
				case 'cache':
					return `${linuxHome}/.cache/${appSlug}`;
				case 'temp':
					return '/tmp';
				case 'exe':
				case 'module':
					return `/opt/${appSlug}/${appSlug}`;
				case 'desktop':
					return `${linuxHome}/Desktop`;
				case 'documents':
					return `${linuxHome}/Documents`;
				case 'downloads':
					return `${linuxHome}/Downloads`;
				case 'music':
					return `${linuxHome}/Music`;
				case 'pictures':
					return `${linuxHome}/Pictures`;
				case 'videos':
					return `${linuxHome}/Videos`;
				case 'logs':
				case 'crashDumps':
					return `${linuxHome}/.config/${appSlug}/logs`;
				default:
					return `${linuxHome}/.config/${appSlug}/${name}`;
			}
		},
		setPath: (name: ElectronAppPathName, value: string): void => {
			pathOverrides.set(name, value);
		},
		getLocale: () => (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US'),
		getSystemLocale: () => (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US'),
		getPreferredSystemLanguages: () =>
			typeof navigator !== 'undefined' && Array.isArray(navigator.languages) && navigator.languages.length > 0
				? [...navigator.languages]
				: ['en-US'],
		getAppMetrics: () => [
			{
				pid: 1000,
				type: 'Browser',
				creationTime: Date.now(),
				cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 },
				memory: { workingSetSize: 65536, peakWorkingSetSize: 65536 },
			},
		],
		getGPUInfo: async (_infoType: string) => ({
			auxAttributes: { glRenderer: 'vibeOS WebGL' },
			gpuDevice: [{ active: true, vendorId: 0, deviceId: 0 }],
		}),
		getGPUFeatureStatus: () => ({
			'2d_canvas': 'enabled',
			gpu_compositing: 'enabled',
			webgl: 'enabled',
			webgl2: 'enabled',
		}),
		getLoginItemSettings: () => ({ ...loginItemSettings }),
		setLoginItemSettings: (settings: Record<string, unknown>) => {
			if (typeof settings?.openAtLogin === 'boolean') loginItemSettings.openAtLogin = settings.openAtLogin;
			if (typeof settings?.openAsHidden === 'boolean') loginItemSettings.openAsHidden = settings.openAsHidden;
		},
		requestSingleInstanceLock: () => {
			singleInstanceLockHeld = true;
			return true;
		},
		releaseSingleInstanceLock: () => {
			singleInstanceLockHeld = false;
		},
		hasSingleInstanceLock: () => singleInstanceLockHeld,
		setAppUserModelId: () => undefined,
		setAsDefaultProtocolClient: (protocol: string) => {
			defaultProtocols.add(protocol.toLowerCase());
			return true;
		},
		isDefaultProtocolClient: (protocol: string) => defaultProtocols.has(protocol.toLowerCase()),
		removeAsDefaultProtocolClient: (protocol: string) => defaultProtocols.delete(protocol.toLowerCase()),
		setBadgeCount: (count: number) => {
			badgeCount = Math.max(0, Number(count) || 0);
			return true;
		},
		getBadgeCount: () => badgeCount,
		disableHardwareAcceleration: () => undefined,
		enableSandbox: () => undefined,
		setAppLogsPath: (customPath?: string) => {
			if (customPath) pathOverrides.set('logs', customPath);
		},
		configureHostResolver: async () => undefined,
		isUnityRunning: () => false,
		isAccessibilitySupportEnabled: () => false,
		setAccessibilitySupportEnabled: () => undefined,
		whenReady: () => readyPromise,
		isReady: () => ready,
		quit: (): void => {
			appEmitter.emit('before-quit', { preventDefault: () => undefined });
			appEmitter.emit('will-quit', { preventDefault: () => undefined });
			cleanupAppResources();
			for (const win of [...ownedWindows]) {
				win.close();
			}
			ownedWindows.clear();
			appEmitter.emit('quit', {}, 0);
		},
		exit: (): void => {
			cleanupAppResources();
			for (const win of [...ownedWindows]) {
				win.destroy();
			}
			ownedWindows.clear();
		},
		relaunch: () => undefined,
		hide: () => {
			for (const win of ownedWindows) {
				win.minimize();
			}
		},
		show: () => {
			for (const win of ownedWindows) {
				win.show();
			}
		},
		focus: () => {
			const first = ownedWindows.values().next().value as BrowserWindow | undefined;
			if (first && !first.isDestroyed()) {
				first.show();
				first.focus();
			}
		},
	});

	const origAppOn = app.on.bind(app);
	app.on = ((event: string | symbol, listener: (...args: unknown[]) => void) => {
		origAppOn(event, listener);
		if (event === 'ready' && ready) {
			queueMicrotask(() => listener({}, {}));
		}
		return app;
	}) as typeof app.on;

	const origAppOnce = app.once.bind(app);
	app.once = ((event: string | symbol, listener: (...args: unknown[]) => void) => {
		if (event === 'ready' && ready) {
			queueMicrotask(() => listener({}, {}));
			return app;
		}
		origAppOnce(event, listener);
		return app;
	}) as typeof app.once;

	const triggerReady = (): void => {
		if (ready) return;
		ready = true;
		resolveReady();
		appEmitter.emit('ready', {}, {});
	};

	const nativeImageMod = {
		createEmpty: () => makeNativeImage(null),
		createFromBuffer: (buffer: Uint8Array, options?: { width?: number; height?: number }) =>
			makeNativeImage(buffer, 'image/png', options),
		createFromDataURL: (dataUrl: string) => {
			const idx = dataUrl.indexOf(',');
			if (idx === -1) return makeNativeImage(null);
			const header = dataUrl.slice(0, idx);
			const mimeMatch = header.match(/^data:([^;]+)/i);
			const mime = mimeMatch ? mimeMatch[1] : 'image/png';
			const b64 = dataUrl.slice(idx + 1);
			if (header.includes(';base64')) {
				return makeNativeImage(BufferShim.from(b64, 'base64'), mime);
			}
			return makeNativeImage(BufferShim.from(decodeURIComponent(b64), 'utf8'), mime);
		},
		createFromPath: (imagePath: string) => {
			const hit = readAsarByAbsOrRel(imagePath);
			if (hit) {
				return makeNativeImage(hit.bytes, hit.mimeType);
			}
			return makeNativeImage(null);
		},
	};

	const dispatchWindowsShellRequest = (
		action: 'openPath' | 'showItemInFolder' | 'trashItem',
		targetPath: string
	): Promise<string> => {
		const cleanPath = String(targetPath ?? '').trim();
		if (!cleanPath) {
			return Promise.resolve('Path is required');
		}
		const payload = {
			action,
			path: cleanPath,
			appId: appSlug,
			platform: isWindowsHost() ? 'win32' : 'linux',
		};
		const globalShellHandler = (
			globalThis as unknown as {
				__vibeosWinShellRequest?: (req: typeof payload) => Promise<string | void> | string | void;
			}
		).__vibeosWinShellRequest;
		if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
			window.dispatchEvent(new CustomEvent('vibeos:win-shell-request', { detail: payload }));
		}
		if (typeof globalShellHandler === 'function') {
			return Promise.resolve(globalShellHandler(payload)).then((res) => (typeof res === 'string' ? res : ''));
		}
		return Promise.resolve('');
	};

	const playFallbackSystemBeep = (): void => {
		try {
			const g = globalThis as unknown as {
				AudioContext?: typeof AudioContext;
				webkitAudioContext?: typeof AudioContext;
			};
			const AudioCtx = g.AudioContext ?? g.webkitAudioContext;
			if (typeof AudioCtx !== 'function') return;
			const ctx = new AudioCtx();
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.type = 'sine';
			osc.frequency.value = 800;
			gain.gain.value = 0.06;
			osc.connect(gain);
			gain.connect(ctx.destination);
			osc.start();
			osc.stop(ctx.currentTime + 0.08);
			osc.onended = () => {
				void ctx.close().catch(() => {});
			};
		} catch {
			// Ignore audio context restrictions in headless or muted environments.
		}
	};

	const shell: ElectronShell = {
		async openExternal(url: string): Promise<void> {
			if (typeof api.openBrowser === 'function') {
				api.openBrowser(url);
			} else if (typeof api.openWebApp === 'function') {
				api.openWebApp(url, url);
			}
		},
		async openPath(targetPath: string): Promise<string> {
			return dispatchWindowsShellRequest('openPath', targetPath);
		},
		showItemInFolder(fullPath: string): void {
			void dispatchWindowsShellRequest('showItemInFolder', fullPath);
		},
		async trashItem(targetPath: string): Promise<void> {
			await dispatchWindowsShellRequest('trashItem', targetPath);
		},
		beep(): void {
			const hostBeep = (
				globalThis as unknown as {
					__vibeosWinSystemAudioBeep?: () => void;
				}
			).__vibeosWinSystemAudioBeep;
			if (typeof hostBeep === 'function') {
				try {
					hostBeep();
					return;
				} catch {
					// Fall through to Web Audio fallback.
				}
			}
			playFallbackSystemBeep();
		},
	};

	interface GuestClipboardBridge {
		readText?: () => string;
		writeText?: (text: string) => void;
		readHTML?: () => string;
		writeHTML?: (markup: string) => void;
		clear?: () => void;
	}

	const getGuestClipboard = (): GuestClipboardBridge | undefined =>
		(globalThis as unknown as { __vibeosGuestClipboard?: GuestClipboardBridge }).__vibeosGuestClipboard;

	const clipboardBuffers = new Map<string, Uint8Array>();
	let clipboardFindText = '';
	const clipboard: ElectronClipboard = {
		readText(): string {
			try {
				const guest = getGuestClipboard();
				if (guest && typeof guest.readText === 'function') {
					const guestText = guest.readText();
					if (typeof guestText === 'string') {
						clipboardFallback = guestText;
						return guestText;
					}
				}
			} catch {
				// Fall back to local clipboard state.
			}
			return clipboardFallback;
		},
		writeText(text: string): void {
			const normalized = String(text ?? '');
			clipboardFallback = normalized;
			try {
				const guest = getGuestClipboard();
				if (guest && typeof guest.writeText === 'function') {
					guest.writeText(normalized);
				}
			} catch {
				// Ignore guest clipboard bridge failures.
			}
			try {
				if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
					void navigator.clipboard.writeText(normalized);
				}
			} catch {
				// Ignore clipboard permission denials.
			}
		},
		readHTML(): string {
			try {
				const guest = getGuestClipboard();
				if (guest && typeof guest.readHTML === 'function') {
					const guestHtml = guest.readHTML();
					if (typeof guestHtml === 'string') {
						clipboardHtmlFallback = guestHtml;
						return guestHtml;
					}
				}
			} catch {
				// Fall back to local HTML clipboard state.
			}
			return clipboardHtmlFallback;
		},
		writeHTML(markup: string): void {
			const normalized = String(markup ?? '');
			clipboardHtmlFallback = normalized;
			try {
				const guest = getGuestClipboard();
				if (guest && typeof guest.writeHTML === 'function') {
					guest.writeHTML(normalized);
				}
			} catch {
				// Ignore guest clipboard bridge failures.
			}
		},
		readImage(): ElectronNativeImage {
			return clipboardImageFallback ?? nativeImageMod.createEmpty();
		},
		writeImage(image: ElectronNativeImage): void {
			clipboardImageFallback = image;
		},
		readFindText(): string {
			return clipboardFindText;
		},
		writeFindText(text: string): void {
			clipboardFindText = String(text ?? '');
		},
		readBuffer(format: string): Uint8Array {
			const hit = clipboardBuffers.get(format);
			if (hit) return new Uint8Array(hit);
			if (format === 'text/plain') {
				const text = clipboard.readText();
				if (text) return new TextEncoder().encode(text);
			}
			if (format === 'text/html') {
				const html = clipboard.readHTML();
				if (html) return new TextEncoder().encode(html);
			}
			return new Uint8Array(0);
		},
		writeBuffer(format: string, buffer: Uint8Array): void {
			const copy = new Uint8Array(buffer.byteLength);
			copy.set(buffer);
			clipboardBuffers.set(format, copy);
		},
		has(format: string): boolean {
			if (clipboardBuffers.has(format)) return true;
			if (format === 'text/plain') return clipboard.readText().length > 0;
			if (format === 'text/html') return clipboard.readHTML().length > 0;
			if (format === 'image/png') return Boolean(clipboardImageFallback && !clipboardImageFallback.isEmpty());
			return false;
		},
		availableFormats(): string[] {
			const formats = new Set<string>(clipboardBuffers.keys());
			if (clipboard.readText()) formats.add('text/plain');
			if (clipboard.readHTML()) formats.add('text/html');
			if (clipboardImageFallback && !clipboardImageFallback.isEmpty()) formats.add('image/png');
			return [...formats];
		},
		clear(): void {
			clipboardFallback = '';
			clipboardHtmlFallback = '';
			clipboardImageFallback = null;
			clipboardBuffers.clear();
			try {
				getGuestClipboard()?.clear?.();
			} catch {
				// Ignore guest clipboard clear failures.
			}
		},
	};

	class RuntimeBrowserWindow extends BrowserWindow {
		public constructor(options: BrowserWindowOptions = {}) {
			super({
				...options,
				appId: options.appId ?? appSlug,
				api: options.api ?? api,
				ipcBus: options.ipcBus ?? ipcBus,
				asar: options.asar ?? meta.asar,
				appPath: options.appPath ?? appPath,
				defaultIcon: options.defaultIcon ?? meta.icon,
				session: options.session ?? defaultSession,
				protocolResolver: options.protocolResolver ?? resolveProtocolUrl,
				resolveSchemeToIframeUrl: options.resolveSchemeToIframeUrl ?? meta.resolveSchemeToIframeUrl,
				sendSync: options.sendSync ?? sendSync,
				clipboard: options.clipboard ?? clipboard,
				shell: options.shell ?? shell,
				getApplicationMenu: options.getApplicationMenu ?? (() => applicationMenu),
			});
			ownedWindows.add(this);
			this.on('closed', () => {
				ownedWindows.delete(this);
				if (ownedWindows.size === 0) {
					appEmitter.emit('window-all-closed');
				}
			});
		}
	}

	class ViewShim {
		public children: unknown[] = [];
		private _bounds = { x: 0, y: 0, width: 0, height: 0 };
		private _visible = true;
		private _bg = '';

		public addChildView(view: unknown, index?: number): void {
			if (typeof index === 'number') this.children.splice(index, 0, view);
			else this.children.push(view);
		}
		public removeChildView(view: unknown): void {
			const idx = this.children.indexOf(view);
			if (idx !== -1) this.children.splice(idx, 1);
		}
		public setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
			this._bounds = { ...bounds };
		}
		public getBounds(): { x: number; y: number; width: number; height: number } {
			return { ...this._bounds };
		}
		public setBackgroundColor(color: string): void {
			this._bg = color;
		}
		public getBackgroundColor(): string {
			return this._bg;
		}
		public setVisible(visible: boolean): void {
			this._visible = Boolean(visible);
		}
		public getVisible(): boolean {
			return this._visible;
		}
	}

	class BrowserViewShim extends ViewShim {
		public readonly webContents: WebContents;
		public constructor(options: BrowserWindowOptions = {}) {
			super();
			const backing = new RuntimeBrowserWindow({ ...options, show: false });
			this.webContents = backing.webContents;
		}
		public setAutoResize(_options: Record<string, boolean>): void {}
	}

	class WebContentsViewShim extends BrowserViewShim {}

	let applicationMenu: unknown = null;
	class MenuItemShim {
		[key: string]: unknown;
		public constructor(options: Record<string, unknown> = {}) {
			this.enabled = true;
			this.visible = true;
			this.checked = false;
			this.type = options.type ?? (options.submenu ? 'submenu' : 'normal');
			Object.assign(this, options);
			if (Array.isArray(options.submenu)) {
				this.submenu = MenuShim.buildFromTemplate(options.submenu);
			}
		}
	}

	function renderPopupMenuDom(
		menu: MenuShim,
		options?: { window?: unknown; x?: number; y?: number; callback?: () => void; _isViewportCoords?: boolean }
	): void {
		if (typeof document === 'undefined' || !document.body || typeof document.createElement !== 'function') {
			return;
		}
		closeActivePopupMenu();
		// Also close any other Electron or fallback context menus currently mounted.
		for (const stale of document.querySelectorAll('.vo-electron-menu, .vo-electron-fallback-ctxmenu, [data-vo-electron-menu]')) {
			stale.remove();
		}

		// Use the real GTK3 popup surface + .g-menu DOM structure so the live XFCE
		// GTK3 theme (Arc-Dark / Adwaita / etc.) paints it identically to native menus.
		const surface = document.createElement('div');
		surface.className = 'vgtk-theme g-window background csd popup vgtk-menu-surface vo-electron-menu';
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

		const popup = document.createElement('div');
		popup.className = 'g-menu';
		popup.setAttribute('role', 'menu');
		popup.setAttribute('data-vgtk', '');
		popup.tabIndex = -1;
		popup.style.position = 'relative';
		popup.style.zIndex = '1';
		popup.style.pointerEvents = 'auto';
		popup.style.margin = '0';
		popup.style.outline = 'none';

		surface.appendChild(decoration);
		surface.appendChild(popup);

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

		const populate = (container: HTMLElement, items: Record<string, unknown>[]): void => {
			const visibleItems = items.filter((it) => it.visible !== false);
			const hasToggleColumn = visibleItems.some(
				(it) => it.type === 'checkbox' || it.type === 'radio'
			);
			let lastWasSeparator = true;
			let pendingSeparator = false;

			for (const item of visibleItems) {
				if (item.type === 'separator') {
					if (!lastWasSeparator) {
						pendingSeparator = true;
					}
					continue;
				}
				if (pendingSeparator) {
					const hr = document.createElement('div');
					hr.className = 'g-separator g-separatormenuitem';
					hr.setAttribute('role', 'separator');
					hr.setAttribute('data-vgtk', '');
					container.appendChild(hr);
					pendingSeparator = false;
				}
				lastWasSeparator = false;

				const row = document.createElement('div');
				row.className = 'g-menuitem';
				row.setAttribute('role', 'menuitem');
				row.setAttribute('data-vgtk', '');
				row.tabIndex = -1;
				const enabled = item.enabled !== false;
				if (!enabled) {
					row.setAttribute('aria-disabled', 'true');
				}

				if (hasToggleColumn) {
					const indicator = document.createElement('span');
					indicator.className = 'vo-electron-menu-toggle';
					if (item.type === 'checkbox' || item.type === 'radio') {
						if (item.checked) {
							indicator.setAttribute('aria-checked', 'true');
							indicator.textContent = item.type === 'radio' ? '\u2022' : '\u2713';
						}
					}
					row.appendChild(indicator);
				}

				const label = document.createElement('span');
				label.className = 'g-label';
				label.setAttribute('data-vgtk', '');
				label.textContent = String(item.label ?? item.role ?? '').replace(/&([^&])/g, '$1');
				row.appendChild(label);

				if (item.submenu) {
					const arrow = document.createElement('span');
					arrow.className = 'g-arrow right vgtk-menu-arrow';
					arrow.setAttribute('data-vgtk', '');
					arrow.textContent = '\u25B8';
					row.appendChild(arrow);
				} else if (typeof item.accelerator === 'string' && item.accelerator) {
					const acc = document.createElement('span');
					acc.className = 'g-accelerator';
					acc.textContent = item.accelerator.replace(/CommandOrControl|CmdOrCtrl/gi, 'Ctrl');
					row.appendChild(acc);
				}

				if (enabled) {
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
						if (item.type === 'checkbox') {
							item.checked = !item.checked;
						} else if (item.type === 'radio') {
							item.checked = true;
						}
						const sub = item.submenu as MenuShim | undefined;
						if (sub && Array.isArray(sub.items)) {
							const rect = row.getBoundingClientRect();
							renderPopupMenuDom(sub, {
								window: options?.window,
								x: Math.round(rect.right),
								y: Math.round(rect.top),
								callback: options?.callback,
								_isViewportCoords: true,
							});
							return;
						}
						closeActivePopupMenu();
						if (typeof item.click === 'function') {
							try {
								(item.click as (menuItem: unknown, browserWindow: unknown, event: unknown) => void)(
									item,
									options?.window ?? ownedWindows.values().next().value,
									ev
								);
							} catch (err) {
								console.warn('[electron/menu] MenuItem click handler threw:', err);
							}
						} else if (item.role === 'quit') {
							app.quit();
						}
						options?.callback?.();
					});
				}
				container.appendChild(row);
			}
		};

		populate(popup, menu.items);
		document.body.appendChild(surface);

		// Convert content-relative (x, y) to top-level viewport coordinates when
		// popup({ window, x, y }) is called by an Electron app (VS Code, Vesktop, etc.).
		let rawX: number;
		let rawY: number;
		const sharedCursor = (globalThis as unknown as { __voLastCursorPoint?: { x: number; y: number } }).__voLastCursorPoint;
		const fallbackCursor = sharedCursor ?? lastCursorPoint;
		if (typeof options?.x === 'number' && typeof options?.y === 'number') {
			if (options._isViewportCoords) {
				rawX = options.x;
				rawY = options.y;
			} else {
				const winObj = (options.window ?? ownedWindows.values().next().value) as
					| { getContentFrame?: () => HTMLIFrameElement | null; getBounds?: () => { x: number; y: number } }
					| undefined;
				const frame = winObj?.getContentFrame?.();
				if (frame) {
					const frameRect = frame.getBoundingClientRect();
					rawX = Math.round(frameRect.left + options.x);
					rawY = Math.round(frameRect.top + options.y);
				} else {
					rawX = options.x;
					rawY = options.y;
				}
			}
		} else {
			rawX = fallbackCursor.x;
			rawY = fallbackCursor.y;
		}

		// Position and flip like GTK3 gtk_menu_popup_at_pointer.
		const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
		const vh = typeof window !== 'undefined' ? window.innerHeight || 720 : 720;
		const rect = popup.getBoundingClientRect();
		const menuW = rect.width || 180;
		const menuH = rect.height || 120;
		let left = rawX;
		if (left + menuW > vw - 4) {
			left = rawX - menuW;
		}
		left = Math.max(4, Math.min(left, vw - menuW - 4));
		let top = rawY;
		if (top + menuH > vh - 4) {
			top = rawY - menuH;
		}
		top = Math.max(4, Math.min(top, vh - menuH - 4));
		surface.style.left = `${Math.round(left)}px`;
		surface.style.top = `${Math.round(top)}px`;

		const dismiss = (): void => {
			closeActivePopupMenu();
			options?.callback?.();
		};
		const onOutside = (ev: Event): void => {
			if (!surface.contains(ev.target as Node | null)) {
				dismiss();
			}
		};
		const onKey = (ev: KeyboardEvent): void => {
			if (ev.key === 'Escape') {
				ev.preventDefault();
				ev.stopPropagation();
				dismiss();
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
		const onBlur = (): void => {
			dismiss();
		};
		const onResize = (): void => {
			dismiss();
		};

		const frameCleanups: Array<() => void> = [];
		const attachFrameDismiss = (doc: Document): void => {
			const onFrameDown = (): void => dismiss();
			const onFrameKey = (ev: KeyboardEvent): void => {
				if (ev.key === 'Escape') dismiss();
			};
			doc.addEventListener('pointerdown', onFrameDown, true);
			doc.addEventListener('mousedown', onFrameDown, true);
			doc.addEventListener('keydown', onFrameKey, true);
			frameCleanups.push(() => {
				try {
					doc.removeEventListener('pointerdown', onFrameDown, true);
					doc.removeEventListener('mousedown', onFrameDown, true);
					doc.removeEventListener('keydown', onFrameKey, true);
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

		window.addEventListener('pointerdown', onOutside, true);
		window.addEventListener('mousedown', onOutside, true);
		window.addEventListener('contextmenu', onOutside, true);
		window.addEventListener('keydown', onKey, true);
		window.addEventListener('blur', onBlur);
		window.addEventListener('resize', onResize);

		activePopupEl = surface;
		activePopupCleanup = () => {
			window.removeEventListener('pointerdown', onOutside, true);
			window.removeEventListener('mousedown', onOutside, true);
			window.removeEventListener('contextmenu', onOutside, true);
			window.removeEventListener('keydown', onKey, true);
			window.removeEventListener('blur', onBlur);
			window.removeEventListener('resize', onResize);
			for (const fn of frameCleanups) fn();
		};
	}

	class MenuShim implements ElectronMenuInstance {
		public items: Record<string, unknown>[] = [];
		public popup(options?: {
			window?: unknown;
			x?: number;
			y?: number;
			positioningItem?: number;
			callback?: () => void;
		}): void {
			renderPopupMenuDom(this, options);
		}
		public closePopup(): void {
			closeActivePopupMenu();
		}
		public append(item: Record<string, unknown>): void {
			this.items.push(item);
		}
		public insert(pos: number, item: Record<string, unknown>): void {
			this.items.splice(pos, 0, item);
		}
		public getMenuItemById(id: string): Record<string, unknown> | null {
			for (const item of this.items) {
				if (item.id === id) return item;
				const sub = item.submenu as MenuShim | undefined;
				if (sub && typeof sub.getMenuItemById === 'function') {
					const found = sub.getMenuItemById(id);
					if (found) return found;
				}
			}
			return null;
		}
		public static buildFromTemplate(template: unknown[] = []): MenuShim {
			const menu = new MenuShim();
			menu.items = template.map((entry) =>
				entry && typeof entry === 'object'
					? new MenuItemShim(entry as Record<string, unknown>)
					: new MenuItemShim({ label: String(entry) })
			);
			return menu;
		}
		public static setApplicationMenu(menu: unknown): void {
			applicationMenu = menu;
		}
		public static getApplicationMenu(): unknown {
			return applicationMenu;
		}
	}

	class TrayShim extends EventEmitterShim {
		private destroyed = false;
		private tooltip = appName;
		private contextMenu: MenuShim | null = null;
		private buttonEl: HTMLButtonElement | null = null;
		private imgEl: HTMLImageElement | null = null;

		public constructor(image: unknown) {
			super();
			ownedTrays.add(this);
			this._mountDom(image);
		}

		private _resolveImageUrl(image: unknown): string {
			if (typeof image === 'string') {
				if (/^(?:data:|http:\/\/|https:\/\/|blob:|\/tango\/|\/electron-apps\/|\/stomp-bookmarks\/|\/themes\/)/i.test(image)) {
					return image;
				}
				const loaded = nativeImageMod.createFromPath(image);
				if (!loaded.isEmpty()) return loaded.toDataURL();
			} else if (image && typeof image === 'object' && 'toDataURL' in image) {
				const imgObj = image as ElectronNativeImage;
				if (typeof imgObj.isEmpty === 'function' ? !imgObj.isEmpty() : true) {
					const url = imgObj.toDataURL();
					if (url && url !== 'data:,') return url;
				}
			}
			return meta.icon || DEFAULT_TRAY_ICON_DATA_URL;
		}

		private _mountDom(image: unknown): void {
			const onWindows = isWindowsHost();
			if (onWindows && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
				window.dispatchEvent(
					new CustomEvent('vibeos:win-tray-notify', {
						detail: {
							op: 'Shell_NotifyIconW',
							message: 'NIM_ADD',
							appId: appSlug,
							tooltip: this.tooltip,
							iconUrl: this._resolveImageUrl(image),
						},
					})
				);
			}
			const container = findPanelTrayContainer(onWindows);
			if (!container || typeof document === 'undefined' || typeof document.createElement !== 'function') {
				return;
			}
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'vo-electron-tray-item';
			btn.title = this.tooltip;
			btn.setAttribute('aria-label', this.tooltip);
			btn.dataset.appId = appSlug;
			btn.style.display = 'inline-flex';
			btn.style.alignItems = 'center';
			btn.style.justifyContent = 'center';
			btn.style.width = '22px';
			btn.style.height = '22px';
			btn.style.padding = '3px';
			btn.style.border = 'none';
			btn.style.borderRadius = '3px';
			btn.style.background = 'transparent';
			btn.style.cursor = 'pointer';
			btn.style.flexShrink = '0';

			const img = document.createElement('img');
			img.width = 16;
			img.height = 16;
			img.alt = '';
			img.draggable = false;
			img.style.width = '16px';
			img.style.height = '16px';
			img.style.objectFit = 'contain';
			img.style.display = 'block';
			img.src = this._resolveImageUrl(image);
			btn.appendChild(img);

			btn.addEventListener('mouseenter', () => {
				btn.style.background = 'rgba(255, 255, 255, 0.14)';
			});
			btn.addEventListener('mouseleave', () => {
				btn.style.background = 'transparent';
			});
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				const bounds = this.getBounds();
				const hadListener = this.emit('click', ev, bounds);
				if (!hadListener) {
					const first = ownedWindows.values().next().value as BrowserWindow | undefined;
					if (first && !first.isDestroyed()) {
						first.show();
						first.focus();
					} else if (this.contextMenu) {
						this.popUpContextMenu();
					}
				}
			});
			btn.addEventListener('dblclick', (ev) => {
				ev.stopPropagation();
				this.emit('double-click', ev, this.getBounds());
			});
			btn.addEventListener('contextmenu', (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				const bounds = this.getBounds();
				this.emit('right-click', ev, bounds);
				this.popUpContextMenu();
			});

			container.appendChild(btn);
			this.buttonEl = btn;
			this.imgEl = img;
			notifySystrayChanged();
		}

		public setToolTip(tip: string): void {
			this.tooltip = tip;
			if (this.buttonEl) {
				this.buttonEl.title = tip;
				this.buttonEl.setAttribute('aria-label', tip);
			}
		}

		public setContextMenu(menu: unknown): void {
			this.contextMenu = menu instanceof MenuShim ? menu : null;
		}

		public setImage(image: unknown): void {
			if (this.imgEl) {
				this.imgEl.src = this._resolveImageUrl(image);
			}
		}

		public setTitle(title: string): void {
			if (this.buttonEl && title) {
				this.buttonEl.title = title;
			}
		}

		public popUpContextMenu(menu?: unknown, position?: { x: number; y: number }): void {
			const target = menu instanceof MenuShim ? menu : this.contextMenu;
			if (!target) return;
			let x = position?.x;
			let y = position?.y;
			if (x === undefined || y === undefined) {
				const bounds = this.getBounds();
				const vh = typeof window !== 'undefined' ? window.innerHeight || 720 : 720;
				x = bounds.x;
				y = bounds.y > vh / 2 ? Math.max(4, bounds.y - 160) : bounds.y + bounds.height + 2;
			}
			target.popup({ x, y });
		}

		public closeContextMenu(): void {
			closeActivePopupMenu();
		}

		public getBounds(): { x: number; y: number; width: number; height: number } {
			if (this.buttonEl && typeof this.buttonEl.getBoundingClientRect === 'function') {
				const r = this.buttonEl.getBoundingClientRect();
				return {
					x: Math.round(r.left),
					y: Math.round(r.top),
					width: Math.round(r.width) || 22,
					height: Math.round(r.height) || 22,
				};
			}
			return { x: 0, y: 0, width: 22, height: 22 };
		}

		public destroy(): void {
			if (this.destroyed) return;
			this.destroyed = true;
			ownedTrays.delete(this);
			if (this.buttonEl) {
				const parent = this.buttonEl.parentElement;
				this.buttonEl.remove();
				this.buttonEl = null;
				this.imgEl = null;
				if (parent && parent.classList.contains('vo-electron-tray') && parent.childElementCount === 0) {
					parent.remove();
				}
				notifySystrayChanged();
			}
			this.removeAllListeners();
		}

		public isDestroyed(): boolean {
			return this.destroyed;
		}
	}

	const lastCursorPoint = { x: 0, y: 0 };
	const onWindowPointerMove = (ev: PointerEvent): void => {
		lastCursorPoint.x = Math.round(ev.clientX);
		lastCursorPoint.y = Math.round(ev.clientY);
	};
	if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
		window.addEventListener('pointermove', onWindowPointerMove, { passive: true });
		runtimeCleanupFns.push(() => {
			window.removeEventListener('pointermove', onWindowPointerMove);
		});
	}

	const getDisplay = (): ElectronDisplay => {
		const w = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
		const h = typeof window !== 'undefined' ? window.innerHeight || 720 : 720;
		const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
		return {
			id: 1,
			bounds: { x: 0, y: 0, width: w, height: h },
			workArea: { x: 0, y: 26, width: w, height: Math.max(200, h - 26) },
			size: { width: w, height: h },
			workAreaSize: { width: w, height: Math.max(200, h - 26) },
			scaleFactor: dpr,
			rotation: 0,
			internal: true,
		};
	};

	const screenEmitter = new EventEmitterShim();
	const onWindowResize = (): void => {
		screenEmitter.emit('display-metrics-changed', {}, getDisplay(), ['bounds', 'workArea']);
	};
	if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
		window.addEventListener('resize', onWindowResize);
		runtimeCleanupFns.push(() => {
			window.removeEventListener('resize', onWindowResize);
		});
	}
	const screenMod = Object.assign(screenEmitter, {
		getPrimaryDisplay: getDisplay,
		getAllDisplays: () => [getDisplay()],
		getDisplayMatching: () => getDisplay(),
		getDisplayNearestPoint: () => getDisplay(),
		getCursorScreenPoint: () => ({ ...lastCursorPoint }),
	});

	let themeSource: 'system' | 'light' | 'dark' = 'system';
	const themeEmitter = new EventEmitterShim();
	if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {
		try {
			const observer = new MutationObserver(() => {
				if (themeSource === 'system') {
					themeEmitter.emit('updated');
				}
			});
			observer.observe(document.documentElement, {
				attributes: true,
				attributeFilter: ['data-gtk-theme', 'data-win-apps-use-light-theme'],
			});
			runtimeCleanupFns.push(() => {
				observer.disconnect();
			});
		} catch {
			// Ignore observer failures in mock DOM environments.
		}
	}

	const nativeTheme: ElectronNativeTheme = Object.assign(themeEmitter, {
		get shouldUseDarkColors(): boolean {
			if (themeSource === 'dark') return true;
			if (themeSource === 'light') return false;
			return isWindowsHost() ? isWindowsDarkTheme() : isDarkGtkTheme();
		},
		shouldUseHighContrastColors: false,
		shouldUseInvertedColorScheme: false,
		get themeSource(): 'system' | 'light' | 'dark' {
			return themeSource;
		},
		set themeSource(value: 'system' | 'light' | 'dark') {
			themeSource = value;
			themeEmitter.emit('updated');
		},
	});

	interface ElectronDialogFilter {
		name: string;
		extensions?: string[];
	}
	interface ElectronOpenDialogOptions {
		title?: string;
		defaultPath?: string;
		buttonLabel?: string;
		filters?: ElectronDialogFilter[];
		properties?: string[];
	}
	interface ElectronSaveDialogOptions {
		title?: string;
		defaultPath?: string;
		buttonLabel?: string;
		filters?: ElectronDialogFilter[];
		properties?: string[];
	}
	interface ElectronMessageBoxOptions {
		type?: 'none' | 'info' | 'error' | 'question' | 'warning';
		title?: string;
		message?: string;
		detail?: string;
		buttons?: string[];
		defaultId?: number;
		cancelId?: number;
		checkboxLabel?: string;
		checkboxChecked?: boolean;
	}

	const parseDialogOptions = <T extends object>(winOrOpts: unknown, opts?: unknown): T => {
		if (opts && typeof opts === 'object') return opts as T;
		if (
			winOrOpts &&
			typeof winOrOpts === 'object' &&
			!('webContents' in (winOrOpts as Record<string, unknown>))
		) {
			return winOrOpts as T;
		}
		return {} as T;
	};

	const toPortalFilters = (filters?: ElectronDialogFilter[]): FileChooserFilter[] | undefined => {
		if (!Array.isArray(filters) || filters.length === 0) return undefined;
		const mapped = filters
			.filter(f => f && typeof f === 'object')
			.map(f => ({
				name: typeof f.name === 'string' && f.name ? f.name : 'Files',
				extensions: Array.isArray(f.extensions) ? f.extensions.map(String) : ['*'],
			}));
		return mapped.length > 0 ? mapped : undefined;
	};

	const splitDefaultPath = (
		defaultPath: string | undefined,
		preferDirectory: boolean
	): { currentFolder?: string; currentName?: string } => {
		if (!defaultPath || typeof defaultPath !== 'string') return {};
		const clean = defaultPath.replace(/\\/g, '/').trim();
		if (!clean) return {};
		if (preferDirectory || clean.endsWith('/')) {
			return { currentFolder: clean.replace(/\/+$/, '') || '/' };
		}
		const slash = clean.lastIndexOf('/');
		if (slash < 0) return { currentName: clean };
		const dir = clean.slice(0, slash) || '/';
		const base = clean.slice(slash + 1);
		return { currentFolder: dir, currentName: base || undefined };
	};

	interface Win32Comdlg32Bridge {
		GetOpenFileName?: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
		GetSaveFileName?: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePath?: string }>;
		GetOpenFileNameSync?: (options: Record<string, unknown>) => string[] | undefined;
		GetSaveFileNameSync?: (options: Record<string, unknown>) => string | undefined;
	}

	const getComdlg32Bridge = (): Win32Comdlg32Bridge | undefined =>
		(globalThis as unknown as { __vibeosComdlg32?: Win32Comdlg32Bridge }).__vibeosComdlg32;

	const dialogMod = {
		showMessageBox: async (winOrOpts: unknown, opts?: unknown) => {
			const cfg = parseDialogOptions<ElectronMessageBoxOptions>(winOrOpts, opts);
			if (typeof document === 'undefined') {
				if (cfg.title || cfg.message) {
					console.info(`[electron/dialog] ${cfg.title ?? appName}: ${cfg.message ?? ''}`);
				}
				return {
					response: typeof cfg.defaultId === 'number' ? cfg.defaultId : 0,
					checkboxChecked: Boolean(cfg.checkboxChecked),
				};
			}
			const hostBridge = (globalThis as unknown as {
				__vibeosIdeHostBridge?: {
					showMessageBox: (options: Record<string, unknown>) => Promise<{ response: number; checkboxChecked: boolean }>;
					showFileChooser: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
				};
			}).__vibeosIdeHostBridge;
			const messageOpts = {
				type: cfg.type ?? 'info',
				title: cfg.title || appName,
				icon: meta.icon,
				message: cfg.message ?? '',
				detail: cfg.detail,
				buttons: Array.isArray(cfg.buttons) && cfg.buttons.length > 0 ? cfg.buttons : ['OK'],
				defaultId: cfg.defaultId,
				cancelId: cfg.cancelId,
				checkboxLabel: cfg.checkboxLabel,
				checkboxChecked: cfg.checkboxChecked,
			};
			if (hostBridge) {
				return hostBridge.showMessageBox(messageOpts);
			}
			const portal = await loadXdgPortal();
			portal.registerPortalDesktopApi(api);
			return portal.showPortalMessageBox(messageOpts);
		},
		showMessageBoxSync: (winOrOpts: unknown, opts?: unknown) => {
			const cfg = parseDialogOptions<ElectronMessageBoxOptions>(winOrOpts, opts);
			return typeof cfg.defaultId === 'number' ? cfg.defaultId : 0;
		},
		showOpenDialog: async (winOrOpts: unknown, opts?: unknown) => {
			const cfg = parseDialogOptions<ElectronOpenDialogOptions>(winOrOpts, opts);
			if (typeof document === 'undefined') {
				return { canceled: true, filePaths: [] as string[] };
			}
			const props = Array.isArray(cfg.properties) ? cfg.properties : [];
			const isDir = props.includes('openDirectory') && !props.includes('openFile');
			const { currentFolder } = splitDefaultPath(
				cfg.defaultPath ?? (isWindowsHost() ? app.getPath('documents') : undefined),
				true
			);
			const openOpts = {
				mode: isDir ? 'select-folder' : 'open',
				title: cfg.title || (isDir ? 'Open Folder' : 'Open File'),
				acceptLabel: cfg.buttonLabel,
				currentFolder,
				multiple: props.includes('multiSelections'),
				showHidden: props.includes('showHiddenFiles'),
				createDirectory: props.includes('createDirectory') || isDir,
				filters: toPortalFilters(cfg.filters),
			} as const;
			const comdlg32 = isWindowsHost() ? getComdlg32Bridge() : undefined;
			if (comdlg32 && typeof comdlg32.GetOpenFileName === 'function') {
				return comdlg32.GetOpenFileName(openOpts as unknown as Record<string, unknown>);
			}
			const hostBridge = (globalThis as unknown as {
				__vibeosIdeHostBridge?: {
					showFileChooser: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
				};
			}).__vibeosIdeHostBridge;
			if (hostBridge) {
				const chosen = await hostBridge.showFileChooser(openOpts as unknown as Record<string, unknown>);
				const fsP = meta.fs?.promises as
					| {
						stat: (p: string) => Promise<{ isDirectory: () => boolean; size: number }>;
						readdir: (p: string, o?: { withFileTypes?: boolean }) => Promise<unknown>;
						readFile: (p: string) => Promise<unknown>;
					}
					| undefined;
				if (!chosen.canceled && Array.isArray(chosen.filePaths) && fsP) {
					await Promise.all(
						chosen.filePaths.map(async (fp) => {
							try {
								const st = await fsP.stat(fp);
								if (st.isDirectory()) {
									await fsP.readdir(fp, { withFileTypes: true });
								} else if (st.size <= 8 * 1024 * 1024) {
									await fsP.readFile(fp);
								}
							} catch { /* best-effort sync cache warmup */ }
						})
					);
				}
				return chosen;
			}
			const portal = await loadXdgPortal();
			portal.registerPortalDesktopApi(api);
			return portal.showPortalFileChooser(openOpts);
		},
		showOpenDialogSync: (winOrOpts?: unknown, opts?: unknown): string[] | undefined => {
			const cfg = parseDialogOptions<ElectronOpenDialogOptions>(winOrOpts, opts);
			const comdlg32 = isWindowsHost() ? getComdlg32Bridge() : undefined;
			if (comdlg32 && typeof comdlg32.GetOpenFileNameSync === 'function') {
				return comdlg32.GetOpenFileNameSync({
					title: cfg.title || 'Open File',
					defaultPath: cfg.defaultPath ?? app.getPath('documents'),
					filters: toPortalFilters(cfg.filters),
					properties: cfg.properties,
				});
			}
			return undefined;
		},
		showSaveDialog: async (winOrOpts: unknown, opts?: unknown) => {
			const cfg = parseDialogOptions<ElectronSaveDialogOptions>(winOrOpts, opts);
			if (typeof document === 'undefined') {
				return { canceled: true, filePath: undefined };
			}
			const props = Array.isArray(cfg.properties) ? cfg.properties : [];
			const { currentFolder, currentName } = splitDefaultPath(
				cfg.defaultPath ?? (isWindowsHost() ? app.getPath('documents') : undefined),
				false
			);
			const saveOpts = {
				mode: 'save',
				title: cfg.title || 'Save File',
				acceptLabel: cfg.buttonLabel,
				currentFolder,
				currentName,
				showHidden: props.includes('showHiddenFiles'),
				createDirectory: true,
				filters: toPortalFilters(cfg.filters),
			} as const;
			const comdlg32 = isWindowsHost() ? getComdlg32Bridge() : undefined;
			if (comdlg32 && typeof comdlg32.GetSaveFileName === 'function') {
				return comdlg32.GetSaveFileName(saveOpts as unknown as Record<string, unknown>);
			}
			const hostBridge = (globalThis as unknown as {
				__vibeosIdeHostBridge?: {
					showFileChooser: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
				};
			}).__vibeosIdeHostBridge;
			const result = hostBridge
				? await hostBridge.showFileChooser(saveOpts as unknown as Record<string, unknown>)
				: await (async () => {
						const portal = await loadXdgPortal();
						portal.registerPortalDesktopApi(api);
						return portal.showPortalFileChooser(saveOpts);
					})();
			return {
				canceled: result.canceled || result.filePaths.length === 0,
				filePath: result.canceled ? undefined : result.filePaths[0],
			};
		},
		showSaveDialogSync: (winOrOpts?: unknown, opts?: unknown): string | undefined => {
			const cfg = parseDialogOptions<ElectronSaveDialogOptions>(winOrOpts, opts);
			const comdlg32 = isWindowsHost() ? getComdlg32Bridge() : undefined;
			if (comdlg32 && typeof comdlg32.GetSaveFileNameSync === 'function') {
				return comdlg32.GetSaveFileNameSync({
					title: cfg.title || 'Save File',
					defaultPath: cfg.defaultPath ?? app.getPath('documents'),
					filters: toPortalFilters(cfg.filters),
					properties: cfg.properties,
				});
			}
			return undefined;
		},
		showErrorBox: (title: string, content: string) => {
			console.error(`[electron/dialog] ${title}: ${content}`);
			if (typeof document !== 'undefined') {
				void loadXdgPortal().then(portal => {
					portal.registerPortalDesktopApi(api);
					return portal.showPortalMessageBox({
						type: 'error',
						title: title || appName,
						icon: meta.icon,
						message: content || '',
						buttons: ['OK'],
					});
				}).catch(() => {});
			}
		},
	};

	const parseNetRequestOptions = (
		options: string | Record<string, unknown>
	): { url: string; method: string; headers: Record<string, string>; redirect: RequestRedirect } => {
		if (typeof options === 'string') {
			return { url: options, method: 'GET', headers: {}, redirect: 'follow' };
		}
		let url = typeof options.url === 'string' ? options.url : '';
		if (!url) {
			const proto = typeof options.protocol === 'string' ? options.protocol : 'https:';
			const rawHost =
				(typeof options.hostname === 'string' && options.hostname) ||
				(typeof options.host === 'string' && options.host) ||
				'localhost';
			const port = options.port !== undefined && options.port !== null && !rawHost.includes(':') ? `:${options.port}` : '';
			const reqPath = typeof options.path === 'string' ? options.path : '/';
			const normPath = reqPath.startsWith('/') ? reqPath : `/${reqPath}`;
			url = `${proto}//${rawHost}${port}${normPath}`;
		}
		const method = typeof options.method === 'string' ? options.method.toUpperCase() : 'GET';
		const headers: Record<string, string> = {};
		if (options.headers && typeof options.headers === 'object') {
			for (const [k, v] of Object.entries(options.headers as Record<string, unknown>)) {
				if (v !== undefined) headers[k] = Array.isArray(v) ? v.map(String).join(', ') : String(v);
			}
		}
		const redirect: RequestRedirect =
			options.redirect === 'manual' || options.redirect === 'error' ? options.redirect : 'follow';
		return { url, method, headers, redirect };
	};

	const netMod = {
		fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
			const urlStr =
				typeof input === 'string'
					? input
					: input instanceof URL
						? input.href
						: input && typeof input === 'object' && 'url' in input
							? String(input.url)
							: '';
			if (urlStr.startsWith('file://')) {
				try {
					const filePath = decodeURIComponent(new URL(urlStr).pathname);
					const hit = readAsarByAbsOrRel(filePath);
					if (hit) {
						return new Response(new Uint8Array(hit.bytes), {
							status: 200,
							headers: { 'Content-Type': hit.mimeType },
						});
					}
				} catch {
					// Fall through to 404 response.
				}
				return new Response(null, { status: 404 });
			}
			const schemeMatch = urlStr.match(/^([a-z][a-z0-9+.-]*):\/\//i);
			if (schemeMatch) {
				const scheme = schemeMatch[1].toLowerCase();
				if (scheme !== 'http' && scheme !== 'https' && protocolMod.isProtocolHandled(scheme)) {
					const hit = await resolveProtocolUrl(urlStr);
					if (hit) {
						return new Response(new Uint8Array(hit.bytes), {
							status: 200,
							headers: { 'Content-Type': hit.mimeType },
						});
					}
					return new Response(null, { status: 404 });
				}
			}
			return wispFetch(input, init);
		},
		request: (options: string | Record<string, unknown>): ElectronNetClientRequest => {
			const parsed = parseNetRequestOptions(options);
			const headers = new Map<string, { name: string; value: string }>();
			for (const [k, v] of Object.entries(parsed.headers)) {
				headers.set(k.toLowerCase(), { name: k, value: v });
			}
			const chunks: Uint8Array[] = [];
			const abortController = new AbortController();
			let aborted = false;
			let ended = false;

			const req = new EventEmitterShim() as ElectronNetClientRequest;
			req.chunkedEncoding = false;
			req.setHeader = (name: string, value: string) => {
				headers.set(name.toLowerCase(), { name, value: String(value) });
			};
			req.getHeader = (name: string) => headers.get(name.toLowerCase())?.value;
			req.removeHeader = (name: string) => {
				headers.delete(name.toLowerCase());
			};
			req.followRedirect = () => undefined;
			req.write = (chunk: unknown, encoding?: string, cb?: () => void) => {
				if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
					if (chunk instanceof Uint8Array) {
						chunks.push(chunk);
					} else if (typeof chunk === 'string') {
						chunks.push(BufferShim.from(chunk, encoding ?? 'utf8'));
					} else if (ArrayBuffer.isView(chunk)) {
						chunks.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
					}
				}
				const done = typeof encoding === 'function' ? (encoding as unknown as () => void) : cb;
				if (done) queueMicrotask(done);
				return true;
			};
			req.abort = () => {
				if (aborted) return;
				aborted = true;
				abortController.abort();
				req.emit('abort');
				req.emit('close');
			};
			req.end = (chunk?: unknown, encoding?: string, cb?: () => void) => {
				if (ended) return req;
				ended = true;
				if (chunk !== undefined && typeof chunk !== 'function') {
					req.write(chunk, encoding);
				}
				const done =
					typeof chunk === 'function'
						? (chunk as () => void)
						: typeof encoding === 'function'
							? (encoding as unknown as () => void)
							: cb;
				req.emit('finish');
				if (done) queueMicrotask(done);

				void (async () => {
					try {
						const reqHeaders: Record<string, string> = {};
						for (const entry of headers.values()) {
							reqHeaders[entry.name] = entry.value;
						}
						const init: RequestInit = {
							method: parsed.method,
							headers: reqHeaders,
							redirect: parsed.redirect,
							signal: abortController.signal,
						};
						if (chunks.length > 0 && parsed.method !== 'GET' && parsed.method !== 'HEAD') {
							init.body = BufferShim.concat(chunks);
						}

						const res = await netMod.fetch(parsed.url, init);
						const resHeaders: Record<string, string | string[]> = {};
						const rawHeaders: string[] = [];
						res.headers.forEach((value, key) => {
							const lower = key.toLowerCase();
							const existing = resHeaders[lower];
							if (existing === undefined) resHeaders[lower] = value;
							else if (Array.isArray(existing)) existing.push(value);
							else resHeaders[lower] = [existing, value];
							rawHeaders.push(key, value);
						});

						const incoming = Object.assign(new EventEmitterShim(), {
							statusCode: res.status,
							statusMessage: res.statusText || '',
							headers: resHeaders,
							rawHeaders,
							httpVersion: '1.1',
							httpVersionMajor: 1,
							httpVersionMinor: 1,
							resume() {
								return incoming;
							},
							pause() {
								return incoming;
							},
							pipe<T extends { write(chunk: unknown): unknown; end(): unknown }>(dest: T): T {
								incoming.on('data', (c) => dest.write(c));
								incoming.on('end', () => dest.end());
								return dest;
							},
						});

						req.emit('response', incoming);

						if (res.body && typeof res.body.getReader === 'function') {
							const reader = res.body.getReader();
							while (true) {
								const { done: streamDone, value } = await reader.read();
								if (streamDone) break;
								if (value && value.byteLength > 0) {
									incoming.emit('data', BufferShim.from(value));
								}
							}
						} else {
							const ab = await res.arrayBuffer();
							if (ab.byteLength > 0) {
								incoming.emit('data', BufferShim.from(new Uint8Array(ab)));
							}
						}
						incoming.emit('end');
						incoming.emit('close');
						req.emit('close');
					} catch (err) {
						if (!aborted) {
							req.emit('error', err instanceof Error ? err : new Error(String(err)));
						}
						req.emit('close');
					}
				})();
				return req;
			};
			return req;
		},
		isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine : true),
		get online(): boolean {
			return typeof navigator !== 'undefined' ? navigator.onLine : true;
		},
		resolveHost: async (_host: string) => ({ endpoints: [] }),
	};

	let feedUrl = '';
	const autoUpdater = Object.assign(new EventEmitterShim(), {
		setFeedURL: (options: unknown) => {
			if (typeof options === 'string') feedUrl = options;
			else if (options && typeof options === 'object' && 'url' in options) {
				feedUrl = String((options as { url: unknown }).url);
			}
		},
		getFeedURL: () => feedUrl,
		checkForUpdates: () => {
			queueMicrotask(() => {
				autoUpdater.emit('checking-for-update');
				autoUpdater.emit('update-not-available', { version: appVersion });
			});
		},
		quitAndInstall: () => undefined,
	});

	const powerMonitor = Object.assign(new EventEmitterShim(), {
		getSystemIdleState: (_idleThreshold: number): 'active' | 'idle' | 'locked' | 'unknown' => 'active',
		getSystemIdleTime: () => 0,
		isOnBatteryPower: () => false,
		getCurrentThermalState: () => 'nominal',
	});

	let nextBlockerId = 1;
	const activeBlockers = new Set<number>();
	const powerSaveBlocker = {
		start: () => {
			const id = nextBlockerId++;
			activeBlockers.add(id);
			return id;
		},
		stop: (id: number) => {
			activeBlockers.delete(id);
		},
		isStarted: (id: number) => activeBlockers.has(id),
	};

	const desktopCapturer = {
		getSources: async () => [],
	};

	const systemPreferences = Object.assign(new EventEmitterShim(), {
		isTrustedAccessibilityClient: () => false,
		getMediaAccessStatus: () => 'granted',
		askForMediaAccess: async () => true,
		getAccentColor: () => '5294e2ff',
		isDarkMode: () => nativeTheme.shouldUseDarkColors,
		getColor: () => '#5294e2',
		getAnimationSettings: () => ({
			shouldRenderRichAnimation: true,
			scrollAnimationsEnabledBySystem: true,
			prefersReducedMotion: false,
		}),
	});

	const shortcuts = new Set<string>();
	const globalShortcut = {
		register: (accelerator: string, _callback: () => void) => {
			shortcuts.add(accelerator);
			return true;
		},
		registerAll: (accelerators: string[], _callback: () => void) => {
			for (const acc of accelerators) shortcuts.add(acc);
		},
		isRegistered: (accelerator: string) => shortcuts.has(accelerator),
		unregister: (accelerator: string) => {
			shortcuts.delete(accelerator);
		},
		unregisterAll: () => {
			shortcuts.clear();
		},
	};

	const safeStorage = {
		isEncryptionAvailable: () => false,
		encryptString: (plainText: string) => BufferShim.from(plainText, 'utf8'),
		decryptString: (encrypted: Uint8Array) => BufferShim.from(encrypted).toString('utf8'),
		getSelectedStorageBackend: () => 'basic_text',
	};

	class NotificationShim extends EventEmitterShim {
		private readonly opts: Record<string, unknown>;
		private nativeNotif: globalThis.Notification | null = null;

		public static isSupported(): boolean {
			return typeof globalThis.Notification !== 'undefined';
		}

		public constructor(options: Record<string, unknown> = {}) {
			super();
			this.opts = options;
		}

		public show(): void {
			try {
				if (typeof globalThis.Notification !== 'undefined' && globalThis.Notification.permission === 'granted') {
					const title = String(this.opts.title ?? appName);
					const body = typeof this.opts.body === 'string' ? this.opts.body : undefined;
					this.nativeNotif = new globalThis.Notification(title, { body });
					this.nativeNotif.onclick = () => this.emit('click');
					this.nativeNotif.onclose = () => this.emit('close');
				}
			} catch {
				// Ignore Notification API errors in restricted contexts.
			}
			this.emit('show');
		}

		public close(): void {
			if (this.nativeNotif) {
				try {
					this.nativeNotif.close();
				} catch {
					// Ignore close failures.
				}
				this.nativeNotif = null;
			}
			this.emit('close');
		}
	}

	class MessagePortMainShim extends EventEmitterShim {
		public _peer: MessagePortMainShim | null = null;
		private _closed = false;
		private _started = false;
		private _pending: Array<{ data: unknown; ports: unknown[] }> = [];

		private _flushPending(): void {
			if (this._closed || this._pending.length === 0) return;
			if (!this._started && this.listenerCount('message') === 0) return;
			const queued = this._pending.splice(0, this._pending.length);
			for (const item of queued) {
				this.emit('message', item);
			}
		}

		public override addListener(event: string, listener: (...args: unknown[]) => void): this {
			super.addListener(event, listener);
			if (event === 'message' && this._pending.length > 0) {
				queueMicrotask(() => this._flushPending());
			}
			return this;
		}

		public postMessage(message: unknown, transfer?: unknown[]): void {
			if (this._closed || !this._peer || this._peer._closed) return;
			const target = this._peer;
			const ports = Array.isArray(transfer) ? transfer : [];
			queueMicrotask(() => {
				if (target._closed) return;
				if (!target._started && target.listenerCount('message') === 0) {
					target._pending.push({ data: message, ports });
					return;
				}
				target.emit('message', { data: message, ports });
			});
		}

		public start(): void {
			if (this._closed) return;
			this._started = true;
			if (this._pending.length > 0) {
				queueMicrotask(() => this._flushPending());
			}
		}

		public close(): void {
			if (this._closed) return;
			this._closed = true;
			this._pending.length = 0;
			this.emit('close');
		}
	}

	class MessageChannelMainShim {
		public readonly port1 = new MessagePortMainShim();
		public readonly port2 = new MessagePortMainShim();
		public constructor() {
			this.port1._peer = this.port2;
			this.port2._peer = this.port1;
		}
	}

	let nextUtilityPid = 2000;
	const utilityProcessMod = {
		fork: (modulePath: string, args: string[] = [], options: Record<string, unknown> = {}): UtilityProcessHandle => {
			const pid = nextUtilityPid++;
			for (const handler of utilityProcessHandlers) {
				const handled = handler(modulePath, args, options, pid);
				if (handled) return handled;
			}
			const proc: UtilityProcessHandle = Object.assign(new EventEmitterShim(), {
				pid,
				postMessage: () => undefined,
				kill: () => {
					queueMicrotask(() => proc.emit('exit', 0));
					return true;
				},
			});
			queueMicrotask(() => proc.emit('spawn'));
			return proc;
		},
	};

	let zoomFactor = 1;
	let zoomLevel = 0;
	const webFrameMod = {
		setZoomFactor: (factor: number) => {
			zoomFactor = factor;
		},
		getZoomFactor: () => zoomFactor,
		setZoomLevel: (level: number) => {
			zoomLevel = level;
		},
		getZoomLevel: () => zoomLevel,
		setVisualZoomLevelLimits: async () => undefined,
		insertCSS: () => 'css-key-1',
		executeJavaScript: async () => undefined,
	};

	const webContentsMod = {
		getAllWebContents: (): WebContents[] => [...ownedWindows].map((w) => w.webContents),
		getFocusedWebContents: (): WebContents | null => {
			for (const w of ownedWindows) {
				if (w.isFocused() && !w.isDestroyed()) return w.webContents;
			}
			const first = ownedWindows.values().next().value as BrowserWindow | undefined;
			return first && !first.isDestroyed() ? first.webContents : null;
		},
		fromId: (id: number): WebContents | undefined => {
			for (const w of ownedWindows) {
				if (w.webContents.id === id) return w.webContents;
			}
			return undefined;
		},
		fromDevToolsTargetId: (_targetId: string): WebContents | undefined => undefined,
	};

	const webUtilsMod = {
		getPathForFile: (file: { name?: string; path?: string }) => file?.path || file?.name || '',
	};

	const contentTracingMod = {
		getCategories: async () => [] as string[],
		startRecording: async () => undefined,
		stopRecording: async (resultFilePath?: string) => resultFilePath || '/tmp/trace.json',
		getTraceBufferUsage: async () => ({ percentage: 0, value: 0 }),
	};

	let crashUpload = false;
	const crashParams: Record<string, string> = {};
	const crashReporterMod = {
		start: (options: Record<string, unknown>) => {
			if (typeof options?.uploadToServer === 'boolean') crashUpload = options.uploadToServer;
		},
		getLastCrashReport: () => null,
		getUploadedReports: () => [] as unknown[],
		getUploadToServer: () => crashUpload,
		setUploadToServer: (upload: boolean) => {
			crashUpload = Boolean(upload);
		},
		addExtraParameter: (key: string, value: string) => {
			crashParams[key] = value;
		},
		removeExtraParameter: (key: string) => {
			delete crashParams[key];
		},
		getParameters: () => ({ ...crashParams }),
	};

	return {
		app,
		BrowserWindow: RuntimeBrowserWindow,
		BaseWindow: RuntimeBrowserWindow,
		BrowserView: BrowserViewShim,
		WebContentsView: WebContentsViewShim,
		View: ViewShim,
		ipcMain: wrappedIpcMain,
		ipcRenderer: ipcBus.ipcRenderer,
		contextBridge,
		session: sessionMod,
		protocol: protocolMod,
		Menu: MenuShim,
		MenuItem: MenuItemShim,
		Tray: TrayShim,
		screen: screenMod,
		nativeTheme,
		nativeImage: nativeImageMod,
		shell,
		clipboard,
		dialog: dialogMod,
		net: netMod,
		autoUpdater,
		powerMonitor,
		powerSaveBlocker,
		desktopCapturer,
		systemPreferences,
		globalShortcut,
		safeStorage,
		Notification: NotificationShim,
		MessageChannelMain: MessageChannelMainShim,
		utilityProcess: utilityProcessMod,
		webFrame: webFrameMod,
		webContents: webContentsMod,
		webUtils: webUtilsMod,
		contentTracing: contentTracingMod,
		crashReporter: crashReporterMod,
		_ownedWindows: ownedWindows,
		_triggerReady: triggerReady,
		_resolveProtocolUrl: resolveProtocolUrl,
	};
}
