import type { WindowApplicationIdentity } from './windowIdentity';
import type {ClientGeometryHints} from './xfwmGeometry';
import type {ClientPaintHost} from './xfwmClientPaint';
import { WINXP_ICON_THEME, resolveWinxpIcon } from './winxpIcons';

export interface DesktopWindow {
	element: HTMLElement;
	content: HTMLElement;
	controls: HTMLElement;
	setTitle(title: string): void;
	setIcon(icon: string): void;
	// moves the window to another taskbar group (the application id)
	setAppId(appId: string, identity?: WindowApplicationIdentity): void;
	// Initial configure may include an explicit viewport client position.
	// Width and height are still outer frame dimensions.
	setSize(width: number, height: number, options?: {initial?: boolean; clientPosition?: {x: number; y: number}}): void;
	setGeometryHints(hints?: ClientGeometryHints): void;
	// Explicit opt-in for a complete renderer-owned client snapshot.
	attachClientPaint(semanticRoot: HTMLElement): ClientPaintHost;
	focus(): void;
	minimize(): void;
	toggleMaximize(): void;
	isMaximized(): boolean;
	isFocused?(): boolean;
	onStateChange?(listener: (state: { maximized: boolean; focused: boolean }) => void): () => void;
	toggleFullscreen?(): void;
	isFullscreen?(): boolean;
	bindDrag(handle: HTMLElement): () => void;
	// the window menu's Move and Resize (xfwm4 keyboard move and resize)
	beginMoveResize(mode: 'move' | 'resize'): void;
	// the window menu's Always on Top
	setKeepAbove(above: boolean): void;
	isKeepAbove(): boolean;
	// A replacement frame strip uses the same xfwm actions as the titlebar.
	bindTitlebar(handle: HTMLElement): () => void;
	close(): void;
	// outer bounds in the windows layer's coordinates, kept inside the
	// workarea; ignored while maximized
	setBounds(left: number, top: number, width: number, height: number): void;
	// shifts the window by (dx, dy) in workarea coordinates; ignored while maximized
	moveBy?(dx: number, dy: number): void;
	// a transient window stays above its parent; a modal one also takes
	// the activation of its parent (xfwm4 behavior)
	setTransientFor(parent: DesktopWindow | null): void;
	setModal(modal: boolean): void;
}

export interface WindowSpec extends WindowApplicationIdentity {
	title: string;
	appId?: string;
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	geometryHints?: ClientGeometryHints;
	position?: 'center';
	x?: number;
	y?: number;
	resizable?: boolean;
	chrome?: boolean;
	// Hides the outer XFWM4 titlebar while keeping outer border, shadow, 8-edge resize
	// handles, taskbar entry, focus/z-index, minimize/maximize/restore, and Alt+Drag.
	frameless?: boolean;
	render: (window: DesktopWindow) => void | (() => void);
	beforeClose?: () => boolean;
}

// HTML windows offered to the native tasklist through Broadway stand-ins.
// GTK toplevels are absent: libxfce4windowing already lists those itself.
export interface NativeShellWindow {
	id: string;
	appId: string;
	desktopId?: string;
	program?: string;
	pid?: number;
	title: string;
	icon: string;
	x: number;
	y: number;
	width: number;
	height: number;
	minimized: boolean;
	maximized: boolean;
	active: boolean;
	workspaceHidden: boolean;
}

export interface NativeShellApi {
	version: 1;
	resolveWindowIdentity?(request: import('./nativeWindowIdentity').NativeWindowIdentityRequest): Promise<import('./nativeWindowIdentity').NativeWindowIdentity>;
	pickWindow?(signal?: AbortSignal): Promise<number>;
	state(): 'legacy' | 'starting' | 'native';
	windows(): NativeShellWindow[];
	// the listener runs once at subscription, then after any list or state change
	subscribe(listener: () => void): () => void;
	activate(id: string): boolean;
	setMinimized(id: string, minimized: boolean): boolean;
	setMaximized(id: string, maximized: boolean): boolean;
	close(id: string): boolean;
}

declare global {
	interface Window {
		vibeosNativeShell?: NativeShellApi;
	}
}

export interface DesktopAPI {
	openWindow(spec: WindowSpec): DesktopWindow;
	openWebApp(title: string, url: string, icon?: string, width?: number, height?: number): DesktopWindow;
	openBrowser(url?: string): void;
	openEmulator(profile?: string): void;
	openAppManager(): void;
	openApp?(appId: string): boolean;
	installWebApp?(url: string, kind: 'stomp' | 'pwa', doc?: Document | null): Promise<void>;
	changeWallpaper(value: string): void;
	getWallpaper(): string;
	getGuestFsSource?(presetKey?: string): import('../nt/explorer/explorerFsBridge').ExplorerFsSource | null;
	panel?: {
		listItems(): Array<{
			id: string;
			title: string;
			icon: string;
			pinned: boolean;
			pinnable: boolean;
			running: boolean;
		}>;
		pin(id: string, value: boolean): void;
		move(id: string, direction: 'up' | 'down'): void;
		plugins?: {
			list(): Array<{ id: string; type: string; title: string; removable: boolean }>;
			add(type: 'showdesktop' | 'clock' | 'directorymenu' | 'separator'): void;
			remove(id: string): void;
			move(id: string, direction: 'left' | 'right'): void;
		};
	};
}

// a row of an applications menu, made from the applications folder
// (src/dom/appRegistry.ts menuAppEntries)
export interface AppEntry {
	label: string;
	genericName?: string;
	// what vibeOS loads (iconUrl), and the desktop file's Icon value it came from
	icon: string;
	iconName?: string;
	description?: string;
	// the desktop file id of an application ('vibeos-browser.desktop')
	desktopId?: string;
	separator?: boolean;
	action?: () => void;
	children?: AppEntry[];
}

// Embedded in a host page (src/dom/embed.ts, which the host bundles into one module that defines
// __VIBEOS_EMBED__), vibeOS's static files are next to that module, in whatever directory the
// host serves it from, so the base is known only where the module runs. The site serves them
// from its root.
declare const __VIBEOS_EMBED__: boolean | undefined;
// (a module the host made from one file of its own, at a blob: URL, has no directory: its host
// resolves every file, setAssetResolver)
const moduleBase = (): string => {
	try {
		return new URL('./', import.meta.url).pathname;
	} catch {
		return '/';
	}
};
export const assetBase: string = typeof __VIBEOS_EMBED__ !== 'undefined' && __VIBEOS_EMBED__ ? moduleBase() : '/';

// The host's names for vibeOS's own pages that a window shows in a frame ('/appfiles/tetris/index.html'
// to 'a1b2c3d4/'), relative to assetBase: the address the browser keeps for such a frame then
// names neither vibeOS nor the page (BrowserHost.pages)
let assetPages: Readonly<Record<string, string>> = {};
export const setAssetPages = (pages: Readonly<Record<string, string>> | undefined): void => {
	assetPages = { ...pages };
};

// A host that serves no directory of vibeOS's (a page in one file, with vibeOS's files inside it)
// names each file's URL itself (BrowserHost.assets): every root-relative path is the host's then,
// including one it does not carry, so no file is ever asked of a directory that is not there
let assetResolver: ((path: string) => string) | null = null;
export const setAssetResolver = (resolve: ((path: string) => string) | undefined): void => {
	assetResolver = resolve ?? null;
};

// a root-relative path of vibeOS's own static files ('/tango/...') as the page must request it
export const assetUrl = (path: string): string =>
	assetResolver && path.startsWith('/')
		? assetResolver(path)
		: Object.hasOwn(assetPages, path)
			? assetBase + assetPages[path]
			: path.startsWith('/') && !path.startsWith(assetBase)
				? assetBase + path.slice(1)
				: path;

let activeIconTheme = 'Tango';
export const setActiveIconTheme = (theme: string): void => {
	activeIconTheme = theme;
};
export const getActiveIconTheme = (): string => activeIconTheme;

export const iconUrl = (name: string): string => {
	if (/^(https?:\/\/|data:|blob:)/i.test(name)) return name;
	if (activeIconTheme === WINXP_ICON_THEME) {
		const mapped = resolveWinxpIcon(name);
		if (mapped) return assetUrl(mapped);
	}
	return name.startsWith('/') ? assetUrl(name) : assetUrl(`/tango/${name}`);
};

// a proxied frame as Stomp's controller makes it (createFrame)
export interface StompFrame extends EventTarget {
	url: string | null;
	title: string | null;
	canGoBack: boolean | null;
	canGoForward: boolean | null;
	go(url: string): Promise<void>;
	back(): Promise<boolean>;
	forward(): Promise<boolean>;
	reload(): Promise<boolean>;
}

export interface StompControllerInstance {
	frames: StompFrame[];
	wait(): Promise<void>;
	createFrame(element: HTMLIFrameElement): StompFrame;
	// the controller's transport (epoxy over wisp): the origin's answer, not a proxied one
	transport: {
		ready?: boolean;
		init?: () => Promise<void>;
		request(remote: URL, method: string, body: BodyInit | null, headers: [string, string][], signal?: AbortSignal): Promise<{ body: ReadableStream<Uint8Array> | null; headers: HeadersInit; status: number; statusText: string }>;
	};
}

// a tab of the page that hosts the desktop: its live frame element and what it shows. The
// integrated browser shows host tabs instead of making frames of its own, so a tab keeps its
// document (and everything in it) as it moves between the host's view and a window.
export interface HostTab {
	// the frame element that shows the tab's document now (a host may swap it for another)
	readonly element: HTMLIFrameElement;
	url(): string;
	title(): string;
	icon(): string | null;
	loading(): boolean;
	canGoBack(): boolean;
	canGoForward(): boolean;
	navigate(url: string): void;
	back(): void;
	forward(): void;
	reload(hard?: boolean): void;
	stop(): void;
	close(): void;
	// the host closed the tab itself
	closed(): boolean;
	// calls back on every change of what the tab shows, and when its element is replaced
	watch(callback: () => void): () => void;
}

export interface HostFetchInit {
	method?: string;
	headers?: Record<string, string>;
	signal?: AbortSignal;
}

// the page that hosts the desktop (src/dom/embed.ts)
export interface BrowserHost {
	controller(): Promise<StompControllerInstance>;
	// a new tab of the host's, loading url
	createTab(url: string): HostTab;
	// the tab is the one the user works in (the host's active tab)
	activate(tab: HostTab): void;
	// the tab's element goes back where the host shows it (before its window closes)
	returnTab(tab: HostTab): void;
	// the host's browser menu, under anchor (its aria-expanded follows the menu): a browser
	// window's menu is the host's own, the same list of items
	openMenu(anchor: HTMLElement): void;
	// a proxied webview that is not a tab (an installed web app's window)
	mountWebview?(iframe: HTMLIFrameElement, url: string): Promise<() => void>;
	// the host's names for vibeOS's pages that windows show in frames (setAssetPages)
	pages?: Readonly<Record<string, string>>;
	// a host that serves no directory of vibeOS's files names each one's URL: a root-relative
	// path ('/tango/...', '/appfiles/tetris/index.html') to the URL the page loads it from, and
	// a URL that loads nothing for a file it does not carry (setAssetResolver)
	assets?: (path: string) => string;
	// the network as the host's proxy reaches it. A desktop with it fetches what it does not
	// carry (the emulator's core, BIOS and disks, src/dom/v86files.ts) through it, so the page
	// itself never asks another site for anything
	fetch?: (url: string, init?: HostFetchInit) => Promise<Response>;
	// the wisp relay the emulator's guest network may use (none: the guest has no network)
	relay?: string | null;
	// the panel button that leaves the desktop for the host's own view
	leaveLabel: string;
	leave(): void;
}
