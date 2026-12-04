// Electron-compatible application runtime for executing real ASAR Electron apps in vibeOS.
import type { DesktopAPI } from '../dom/types';
import type { AsarArchive } from './asar';
import {
	BrowserWindow,
	type BrowserWindowOptions,
	type ElectronSessionLike,
} from './browserWindow';
import { contextBridge, createIpcBus, type ContextBridge, type IpcMain, type IpcRenderer } from './ipc';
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

function createSession(): ElectronSessionLike {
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

	const defaultSession = createSession();
	const partitionSessions = new Map<string, ElectronSessionLike>();
	const sessionMod = {
		defaultSession,
		fromPartition(partition: string): ElectronSessionLike {
			let s = partitionSessions.get(partition);
			if (!s) {
				s = createSession();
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

	const handledProtocols = new Set<string>();
	const protocolMod = {
		handle: (scheme: string, _handler: unknown) => {
			handledProtocols.add(scheme);
		},
		unhandle: (scheme: string) => {
			handledProtocols.delete(scheme);
		},
		isProtocolHandled: (scheme: string) => handledProtocols.has(scheme),
		registerSchemesAsPrivileged: () => undefined,
		registerFileProtocol: (scheme: string) => {
			handledProtocols.add(scheme);
			return true;
		},
		registerStringProtocol: (scheme: string) => {
			handledProtocols.add(scheme);
			return true;
		},
		registerHttpProtocol: (scheme: string) => {
			handledProtocols.add(scheme);
			return true;
		},
		registerBufferProtocol: (scheme: string) => {
			handledProtocols.add(scheme);
			return true;
		},
		interceptFileProtocol: () => true,
	};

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
		fetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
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
		ipcMain: ipcBus.ipcMain,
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
	};
}
