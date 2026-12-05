// Electron-compatible application runtime for executing real ASAR Electron apps in vibeOS.
import type { DesktopAPI } from '../dom/types';
import type { AsarArchive } from './asar';
import {
	BrowserWindow,
	type BrowserWindowOptions,
	type ElectronProtocolResolver,
	type ElectronSessionLike,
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
import { BufferShim, EventEmitterShim } from './nodeShims';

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

export interface ElectronApp extends EventEmitterShim {
	name: string;
	readonly version: string;
	readonly isPackaged: boolean;
	readonly commandLine: ElectronCommandLine;
	readonly dock: undefined;
	getName(): string;
	setName(name: string): void;
	getVersion(): string;
	getAppPath(): string;
	getPath(name: ElectronAppPathName): string;
	setPath(name: ElectronAppPathName, value: string): void;
	getLocale(): string;
	getAppMetrics(): unknown[];
	getLoginItemSettings(): { openAtLogin: boolean; openAsHidden: boolean };
	setLoginItemSettings(settings: unknown): void;
	requestSingleInstanceLock(additionalData?: unknown): boolean;
	releaseSingleInstanceLock(): void;
	setAppUserModelId(id: string): void;
	setAsDefaultProtocolClient(protocol: string, path?: string, args?: string[]): boolean;
	isDefaultProtocolClient(protocol: string): boolean;
	removeAsDefaultProtocolClient(protocol: string): boolean;
	setBadgeCount(count: number): boolean;
	getBadgeCount(): number;
	disableHardwareAcceleration(): void;
	whenReady(): Promise<void>;
	isReady(): boolean;
	quit(): void;
	exit(exitCode?: number): void;
	relaunch(options?: unknown): void;
	hide(): void;
	focus(options?: unknown): void;
}

export interface ElectronNativeImage {
	isEmpty(): boolean;
	getSize(): { width: number; height: number };
	toDataURL(): string;
	toPNG(): BufferShim;
	toJPEG(quality: number): BufferShim;
	resize(options: { width?: number; height?: number }): ElectronNativeImage;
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
	readText(): string;
	writeText(text: string): void;
	readHTML(): string;
	writeHTML(markup: string): void;
	clear(): void;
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

export interface ElectronRuntimeMeta {
	appId?: string;
	name?: string;
	version?: string;
	appPath?: string;
	icon?: string;
	asar?: AsarArchive;
	deferReady?: boolean;
}

export interface ElectronAppRuntime {
	app: ElectronApp;
	BrowserWindow: typeof BrowserWindow;
	ipcMain: IpcMain;
	ipcRenderer: IpcRenderer;
	contextBridge: ContextBridge;
	session: {
		defaultSession: ElectronSessionLike;
		fromPartition(partition: string, options?: unknown): ElectronSessionLike;
	};
	protocol: {
		handle(scheme: string, handler: unknown): void;
		unhandle(scheme: string): void;
		isProtocolHandled(scheme: string): boolean;
		registerSchemesAsPrivileged(customSchemes: unknown[]): void;
		registerFileProtocol(scheme: string, handler: unknown): boolean;
		registerStringProtocol(scheme: string, handler: unknown): boolean;
		registerHttpProtocol(scheme: string, handler: unknown): boolean;
		registerBufferProtocol(scheme: string, handler: unknown): boolean;
		interceptFileProtocol(scheme: string, handler: unknown): boolean;
	};
	Menu: {
		new (): { items: unknown[]; popup(): void; append(item: unknown): void; insert(pos: number, item: unknown): void };
		buildFromTemplate(template: unknown[]): { items: unknown[]; popup(): void; append(item: unknown): void; insert(pos: number, item: unknown): void };
		setApplicationMenu(menu: unknown): void;
		getApplicationMenu(): unknown;
	};
	MenuItem: new (options: Record<string, unknown>) => Record<string, unknown>;
	Tray: new (image: unknown) => EventEmitterShim & {
		setToolTip(tip: string): void;
		setContextMenu(menu: unknown): void;
		setImage(image: unknown): void;
		setTitle(title: string): void;
		popUpContextMenu(menu?: unknown): void;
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
		createFromBuffer(buffer: Uint8Array): ElectronNativeImage;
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
		request(options: string | Record<string, unknown>): EventEmitterShim & {
			setHeader(name: string, value: string): void;
			getHeader(name: string): string | undefined;
			removeHeader(name: string): void;
			write(chunk: unknown): void;
			end(chunk?: unknown): void;
			abort(): void;
		};
		isOnline(): boolean;
	};
	autoUpdater: EventEmitterShim & {
		setFeedURL(options: unknown): void;
		getFeedURL(): string;
		checkForUpdates(): void;
		quitAndInstall(): void;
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
	};
	Notification: (new (options?: Record<string, unknown>) => EventEmitterShim & {
		show(): void;
		close(): void;
	}) & { isSupported(): boolean };
	readonly _ownedWindows: Set<BrowserWindow>;
	_triggerReady(): void;
	_resolveProtocolUrl: ElectronProtocolResolver;
}

let clipboardFallback = '';

function makeNativeImage(bytes: Uint8Array | null, mime = 'image/png'): ElectronNativeImage {
	const buf = bytes ? BufferShim.from(bytes) : BufferShim.alloc(0);
	let template = false;
	const img: ElectronNativeImage = {
		isEmpty: () => buf.byteLength === 0,
		getSize: () => (buf.byteLength > 0 ? { width: 64, height: 64 } : { width: 0, height: 0 }),
		toDataURL: () => (buf.byteLength > 0 ? `data:${mime};base64,${buf.toString('base64')}` : 'data:,'),
		toPNG: () => buf,
		toJPEG: () => buf,
		resize: () => img,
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

function createSession(protocolBridge?: ElectronSessionLike['protocol']): ElectronSessionLike {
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
		protocol: protocolBridge ?? {
			handle: () => undefined,
			registerFileProtocol: () => undefined,
			registerStringProtocol: () => undefined,
			unhandle: () => undefined,
		},
	};
}

export function createElectronRuntime(api: DesktopAPI, meta: ElectronRuntimeMeta = {}): ElectronAppRuntime {
	let appName = meta.name ?? 'vibeOS Electron App';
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

	const syncMainListeners = new Map<string, Set<IpcMainListener>>();
	const wrappedIpcMain: IpcMain = {
		handle: (channel, listener) => ipcBus.ipcMain.handle(channel, listener),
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
		{ kind: 'handle' | 'file' | 'string' | 'buffer' | 'http'; handler: unknown }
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
		registerHttpProtocol: (scheme: string, handler: unknown) => {
			protocolHandlers.set(scheme.toLowerCase(), { kind: 'http', handler });
			return true;
		},
		registerBufferProtocol: (scheme: string, handler: unknown) => {
			protocolHandlers.set(scheme.toLowerCase(), { kind: 'buffer', handler });
			return true;
		},
		interceptFileProtocol: () => true,
	};

	const readAsarByAbsOrRel = (filePath: string): { bytes: Uint8Array; mimeType: string } | null => {
		if (!meta.asar) return null;
		const norm = filePath.replace(/\\/g, '/');
		const rel = norm.startsWith(`${appPath}/`) ? norm.slice(appPath.length + 1) : norm.replace(/^\/+/, '');
		if (!rel || !meta.asar.exists(rel) || !meta.asar.stat(rel).isFile()) return null;
		return {
			bytes: meta.asar.readFile(rel),
			mimeType: guessAsarMimeType(rel),
		};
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
		registerFileProtocol: (scheme, handler) => {
			protocolMod.registerFileProtocol(scheme, handler);
		},
		registerStringProtocol: (scheme, handler) => {
			protocolMod.registerStringProtocol(scheme, handler);
		},
		unhandle: (scheme) => protocolMod.unhandle(scheme),
	};

	const defaultSession = createSession(sessionProtocolBridge);
	const partitionSessions = new Map<string, ElectronSessionLike>();
	const sessionMod = {
		defaultSession,
		fromPartition(partition: string): ElectronSessionLike {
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
	let badgeCount = 0;
	let ready = !meta.deferReady;
	let resolveReady!: () => void;
	const readyPromise = new Promise<void>((resolve) => {
		resolveReady = resolve;
	});
	if (ready) {
		resolveReady();
	}

	const appEmitter = new EventEmitterShim();
	const app: ElectronApp = Object.assign(appEmitter, {
		get name(): string {
			return appName;
		},
		set name(val: string) {
			appName = val;
		},
		version: appVersion,
		isPackaged: true,
		dock: undefined,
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
			switch (name) {
				case 'home':
					return '/home/user';
				case 'appData':
					return '/home/user/.config';
				case 'userData':
				case 'sessionData':
					return `/home/user/.config/${appSlug}`;
				case 'cache':
					return `/home/user/.cache/${appSlug}`;
				case 'temp':
					return '/tmp';
				case 'exe':
				case 'module':
					return `/opt/${appSlug}/${appSlug}`;
				case 'desktop':
					return '/home/user/Desktop';
				case 'documents':
					return '/home/user/Documents';
				case 'downloads':
					return '/home/user/Downloads';
				case 'music':
					return '/home/user/Music';
				case 'pictures':
					return '/home/user/Pictures';
				case 'videos':
					return '/home/user/Videos';
				case 'logs':
				case 'crashDumps':
					return `/home/user/.config/${appSlug}/logs`;
				default:
					return `/home/user/.config/${appSlug}/${name}`;
			}
		},
		setPath: (name: ElectronAppPathName, value: string): void => {
			pathOverrides.set(name, value);
		},
		getLocale: () => (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US'),
		getAppMetrics: () => [],
		getLoginItemSettings: () => ({ openAtLogin: false, openAsHidden: false }),
		setLoginItemSettings: () => undefined,
		requestSingleInstanceLock: () => true,
		releaseSingleInstanceLock: () => undefined,
		setAppUserModelId: () => undefined,
		setAsDefaultProtocolClient: () => true,
		isDefaultProtocolClient: () => false,
		removeAsDefaultProtocolClient: () => true,
		setBadgeCount: (count: number) => {
			badgeCount = count;
			return true;
		},
		getBadgeCount: () => badgeCount,
		disableHardwareAcceleration: () => undefined,
		whenReady: () => readyPromise,
		isReady: () => ready,
		quit: (): void => {
			appEmitter.emit('before-quit', { preventDefault: () => undefined });
			appEmitter.emit('will-quit', { preventDefault: () => undefined });
			for (const win of [...ownedWindows]) {
				win.close();
			}
			ownedWindows.clear();
			appEmitter.emit('quit', {}, 0);
		},
		exit: (): void => {
			for (const win of [...ownedWindows]) {
				win.destroy();
			}
			ownedWindows.clear();
		},
		relaunch: () => undefined,
		hide: () => undefined,
		focus: () => undefined,
	});

	const origAppOn = app.on.bind(app);
	app.on = ((event: string | symbol, listener: (...args: unknown[]) => void) => {
		origAppOn(event, listener);
		if (event === 'ready' && ready) {
			queueMicrotask(() => listener({}, {}));
		}
		return app;
	}) as typeof app.on;

	const triggerReady = (): void => {
		if (ready) return;
		ready = true;
		resolveReady();
		appEmitter.emit('ready', {}, {});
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
				sendSync: options.sendSync ?? sendSync,
				clipboard: options.clipboard ?? clipboard,
				shell: options.shell ?? shell,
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

	let applicationMenu: unknown = null;
	class MenuItemShim {
		[key: string]: unknown;
		public constructor(options: Record<string, unknown> = {}) {
			Object.assign(this, options);
		}
	}

	class MenuShim {
		public items: unknown[] = [];
		public popup(): void {}
		public append(item: unknown): void {
			this.items.push(item);
		}
		public insert(pos: number, item: unknown): void {
			this.items.splice(pos, 0, item);
		}
		public static buildFromTemplate(template: unknown[] = []): MenuShim {
			const menu = new MenuShim();
			menu.items = template.map((entry) =>
				entry && typeof entry === 'object' ? new MenuItemShim(entry as Record<string, unknown>) : entry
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
		public constructor(_image: unknown) {
			super();
		}
		public setToolTip(_tip: string): void {}
		public setContextMenu(_menu: unknown): void {}
		public setImage(_image: unknown): void {}
		public setTitle(_title: string): void {}
		public popUpContextMenu(_menu?: unknown): void {}
		public getBounds(): { x: number; y: number; width: number; height: number } {
			return { x: 0, y: 0, width: 22, height: 22 };
		}
		public destroy(): void {
			this.destroyed = true;
			this.removeAllListeners();
		}
		public isDestroyed(): boolean {
			return this.destroyed;
		}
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
	const screenMod = Object.assign(screenEmitter, {
		getPrimaryDisplay: getDisplay,
		getAllDisplays: () => [getDisplay()],
		getDisplayMatching: () => getDisplay(),
		getDisplayNearestPoint: () => getDisplay(),
		getCursorScreenPoint: () => ({ x: 0, y: 0 }),
	});

	let themeSource: 'system' | 'light' | 'dark' = 'dark';
	const themeEmitter = new EventEmitterShim();
	const nativeTheme: ElectronNativeTheme = Object.assign(themeEmitter, {
		get shouldUseDarkColors(): boolean {
			if (themeSource === 'dark') return true;
			if (themeSource === 'light') return false;
			try {
				return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
			} catch {
				return true;
			}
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

	const nativeImageMod = {
		createEmpty: () => makeNativeImage(null),
		createFromBuffer: (buffer: Uint8Array) => makeNativeImage(buffer),
		createFromDataURL: (dataUrl: string) => {
			const idx = dataUrl.indexOf(',');
			if (idx === -1) return makeNativeImage(null);
			const b64 = dataUrl.slice(idx + 1);
			return makeNativeImage(BufferShim.from(b64, 'base64'));
		},
		createFromPath: (imagePath: string) => {
			if (meta.asar) {
				const norm = imagePath.replace(/\\/g, '/');
				const rel = norm.startsWith(`${appPath}/`) ? norm.slice(appPath.length + 1) : norm.replace(/^\/+/, '');
				if (meta.asar.exists(rel)) {
					try {
						const mime = rel.endsWith('.ico')
							? 'image/x-icon'
							: rel.endsWith('.svg')
								? 'image/svg+xml'
								: rel.endsWith('.webp')
									? 'image/webp'
									: 'image/png';
						return makeNativeImage(meta.asar.readFile(rel), mime);
					} catch {
						return makeNativeImage(null);
					}
				}
			}
			return makeNativeImage(null);
		},
	};

	const shell: ElectronShell = {
		async openExternal(url: string): Promise<void> {
			api.openBrowser(url);
		},
		async openPath(): Promise<string> {
			return '';
		},
		showItemInFolder(): void {},
		async trashItem(): Promise<void> {},
		beep(): void {},
	};

	const clipboard: ElectronClipboard = {
		readText(): string {
			return clipboardFallback;
		},
		writeText(text: string): void {
			clipboardFallback = text;
			try {
				if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
					void navigator.clipboard.writeText(text);
				}
			} catch {
				// Ignore clipboard permission denials.
			}
		},
		readHTML(): string {
			return '';
		},
		writeHTML(): void {},
		clear(): void {
			clipboardFallback = '';
		},
	};

	const dialogMod = {
		showMessageBox: async () => ({ response: 0, checkboxChecked: false }),
		showMessageBoxSync: () => 0,
		showOpenDialog: async () => ({ canceled: true, filePaths: [] as string[] }),
		showOpenDialogSync: () => undefined,
		showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
		showSaveDialogSync: () => undefined,
		showErrorBox: (title: string, content: string) => {
			console.error(`[electron/dialog] ${title}: ${content}`);
		},
	};

	const netMod = {
		fetch: async (...args: Parameters<typeof fetch>): Promise<Response> => {
			const input = args[0];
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
			return globalThis.fetch(...args);
		},
		request: (_options: string | Record<string, unknown>) => {
			const req = new EventEmitterShim() as EventEmitterShim & {
				setHeader(name: string, value: string): void;
				getHeader(name: string): string | undefined;
				removeHeader(name: string): void;
				write(chunk: unknown): void;
				end(chunk?: unknown): void;
				abort(): void;
			};
			const headers = new Map<string, string>();
			req.setHeader = (name, value) => headers.set(name.toLowerCase(), value);
			req.getHeader = (name) => headers.get(name.toLowerCase());
			req.removeHeader = (name) => {
				headers.delete(name.toLowerCase());
			};
			req.write = () => undefined;
			req.end = () => {
				queueMicrotask(() => req.emit('error', new Error('Electron net.request disabled in browser sandbox')));
			};
			req.abort = () => {
				req.emit('abort');
			};
			return req;
		},
		isOnline: () => (typeof navigator !== 'undefined' ? navigator.onLine : true),
	};

	const autoUpdater = Object.assign(new EventEmitterShim(), {
		setFeedURL: () => undefined,
		getFeedURL: () => '',
		checkForUpdates: () => undefined,
		quitAndInstall: () => undefined,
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
		isDarkMode: () => true,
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
	};

	class NotificationShim extends EventEmitterShim {
		public static isSupported(): boolean {
			return false;
		}
		public constructor(_options?: Record<string, unknown>) {
			super();
		}
		public show(): void {}
		public close(): void {}
	}

	return {
		app,
		BrowserWindow: RuntimeBrowserWindow,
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
		powerSaveBlocker,
		desktopCapturer,
		systemPreferences,
		globalShortcut,
		safeStorage,
		Notification: NotificationShim,
		_ownedWindows: ownedWindows,
		_triggerReady: triggerReady,
		_resolveProtocolUrl: resolveProtocolUrl,
	};
}
