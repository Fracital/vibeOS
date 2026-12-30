// vibeBrowser uses the vendored Stomp proxy in scripts/stomp/.
import 'chrome-tabs/css/chrome-tabs.css';
import './browser.css';
import { VibeChromeTabs } from './chromeTabStrip';
import {floatBrowserWindow, registerBrowserGroup} from './browserDock';
import type {BrowserDockGroup, DockTab} from './browserDock';
import type { BrowserHost, DesktopAPI, DesktopWindow, HostTab, StompControllerInstance, StompFrame } from './types';
import { assetUrl, iconUrl } from './types';
import {
	inspectSite,
	installSite,
	installedSites,
	normalizedSiteUrl,
	setDirectFetch,
	setProxyFetch,
	siteAppId,
	uninstallSite,
} from './catalog';
import type { InstalledSite } from './catalog';
import { openVibeosApp } from './appRegistry';
import { googleDrive } from './googleDriveSync';
import { defaultStompBookmarks, loadBrowserBookmarks, saveBrowserBookmarks } from './bookmarks';
import type { BrowserBookmark } from './bookmarks';
import { getRelayUrl, isRelayAvailable, onRelayChange, reportRelayFailure, resolveRelayUrl } from './relayEndpoints';
import {
	createStompTransportConfig,
	sharedHostsTable,
	sharedLoopbackRouter,
	type StompLoopbackHandler,
	type StompTransportDescriptor,
} from './holyWispClient';

export function isWin32CustomSchemeUrl(rawUrl: string): boolean {
	return /^roblox-studio(?:-auth)?:\/+/i.test(rawUrl.trim());
}

export function tryForwardCustomSchemeNavigation(
	api: DesktopAPI,
	rawUrl: string,
	launcher?: (api: DesktopAPI, url: string) => boolean,
): boolean {
	const trimmed = rawUrl.trim();
	if (!isWin32CustomSchemeUrl(trimmed)) return false;
	if (launcher) {
		return launcher(api, trimmed);
	}
	void import('./win32Runner').then(({ launchWin32Command }) => {
		launchWin32Command(api, trimmed);
	});
	return true;
}

interface StompConstructor {
	new (options: {
		serviceworker: ServiceWorkerRegistration;
		transport: StompTransportDescriptor;
		directory: string;
		codec: string;
		hosts?: Record<string, string>;
		loopbackHandler?: StompLoopbackHandler;
		onOpen(url: string, source?: StompFrame): void;
	}): StompControllerInstance;
	register(directory: string, options?: { assets?: { serviceWorker?: string } }): Promise<ServiceWorkerRegistration>;
}

const stompDirectory = '/scripts/stomp/';
// vibeOS's wrapper around Stomp's unmodified serviceWorker.js: it adds COEP to
// the proxied pages and workers so they can load inside the isolated desktop
const stompServiceWorker = 'vibeos-isolation-sw.js';
const sandboxRunnerOrigin = 'https://vibeos.yeetahyeetah.workers.dev';
const sandboxRunnerUrl = `${sandboxRunnerOrigin}/proxy-runner`;
const sandboxRunnerChannel = 'vibeos-proxy-runner';
const useCrossOriginRunner = (): boolean => !browserHost && location.hostname === 'vibeos.fracit.al';
let controllerPromise: Promise<StompControllerInstance> | null = null;
let controllerScriptPromise: Promise<void> | null = null;
let openFromProxy: (url: string, source?: StompFrame) => void = () => {};
const frameOpeners = new WeakMap<StompFrame, (url: string) => void>();
interface BrowserRegistration {
	element: HTMLElement;
	openTab(url: string): void;
	adoptTab(tab: HostTab, foreground: boolean): void;
	release(): HostWindowState;
	runKey(command: HostKey): void;
	activeHostTab(): HostTab | null;
	z(): number;
}
const browserWindows = new Set<BrowserRegistration>();
const browserDockGroups = new WeakMap<HTMLElement, BrowserDockGroup>();

// a page that embeds the desktop (src/dom/embed.ts) lends the browser its tabs: each browser
// tab is then one of the host's, its frame element moved into the window and back, live
let browserHost: BrowserHost | null = null;
export function setBrowserHost(host: BrowserHost): void {
	browserHost = host;
	setDirectFetch(false);
}

export type HostKey = 'newTab' | 'closeTab' | 'restoreTab' | 'reload' | 'hardReload';

// where a browser window was and which host tabs it held, so the host's tabs come back in
// their windows the next time the desktop shows
export interface HostWindowState {
	tabs: HostTab[];
	active: HostTab | null;
	bounds: { x: number; y: number; width: number; height: number };
	maximized: boolean;
}

export interface LaunchOptions {
	tabs?: HostTab[];
	active?: HostTab | null;
	bounds?: HostWindowState['bounds'];
	maximized?: boolean;
	// a tab another window hands over (a tab dragged out of its strip, browserDock.ts)
	initialTab?: DockTab;
}

// Re-parenting an iframe with appendChild or insertBefore unloads its document.
// Chromium's atomic Element.moveBefore (Chrome 133+) keeps the browsing context,
// so a tab moved between windows keeps its form, scroll and history state.
type MovableParent = Element & {moveBefore?: (node: Node, child: Node | null) => void};
const canMoveFrames = (): boolean => typeof (Element.prototype as MovableParent).moveBefore === 'function';

interface RunnerTabState {
	ready: boolean;
	initialized: boolean;
	canGoBack: boolean;
	canGoForward: boolean;
	loading: boolean;
	pendingUrl: string | null;
	readyTimer: number;
	queue: Array<Record<string, unknown>>;
	post(message: Record<string, unknown>): void;
}

interface LiveTabTransfer {
	iframe: HTMLIFrameElement;
	// the host's tab the window shows (an embedded desktop): its element moves to the new
	// window, or is laid over it, and the host keeps the tab
	host: HostTab | null;
	available(): boolean;
	// detaches the tab from its source window without unloading the iframe
	release(): {frame: StompFrame | null; owner: StompControllerInstance | null; runner: RunnerTabState | null};
}

// Snapshots handed to another window carry the live tab so it can be adopted.
const liveTabs = new WeakMap<DockTab, LiveTabTransfer>();

// Moving a frame element to another parent unloads its document. An atomic move (Chrome's
// moveBefore) keeps the document, its scripts, scroll and focus alive. Without one, the frame
// stays where the host keeps it and is laid over the panel instead (overlayFrame).
function placeFrame(panel: HTMLElement, frame: HTMLIFrameElement): boolean {
	if(frame.parentNode === panel)return true;
	if(!canMoveFrames() || !frame.isConnected || !panel.isConnected)return false;
	try {
		(panel as MovableParent).moveBefore?.(frame, panel.firstChild);
		return frame.parentNode === panel;
	}catch {
		return false;
	}
}

// what may cover a window's panel: other windows, and the desktop's and the window's own menus
const windowMenus = '.vibe-browser-menu, .vibe-browser-tab-menu, .vibe-browser-install-popover, .vibe-browser-menubar-dropdown, .vibe-browser-popover';
const overlayCovers = [
	...[
		'.vo-window', '.vo-application-menu', '.vo-context-menu', '.vo-desktop-popup', '.vo-panel-popup',
		'.vo-desktop-icon-menu', '.vo-desktop-icon-dialog', '.vo-directory-menu-popup', '.vo-session-overlay',
		'.vibe-browser-menu', '.vibe-browser-tab-menu', '.vibe-browser-install-popover',
		'.vibe-browser-menubar-dropdown', '.vibe-browser-popover',
	].map((selector) => `#vibeos-root ${selector}`),
	// (the taskbar's popup and the window menu are the page body's)
	'body > .vo-docklike-popup', 'body > .vo-window-popup',
].join(', ');

const overlayProperties = ['position', 'left', 'top', 'width', 'height', 'inset', 'transform', 'visibility', 'z-index', 'clip-path'];

// the frame of a host tab that could not be moved: fixed over its panel, shown only where no
// window or menu above it covers the panel (the frame is drawn over the whole desktop)
function overlayFrame(panel: HTMLElement, frame: () => HTMLIFrameElement, win: HTMLElement): () => void {
	let raf = 0;
	let disposed = false;
	let lastLeft = NaN;
	let lastTop = NaN;
	let lastWidth = NaN;
	let lastHeight = NaN;
	let lastZ = NaN;
	let lastShown: boolean | null = null;
	let lastCovered = false;
	const covers = (box: DOMRect, rect: DOMRect): boolean =>
		rect.right > box.left && rect.left < box.right && rect.bottom > box.top && rect.top < box.bottom;
	const update = () => {
		const element = frame();
		if(element.parentNode === panel)return;
		const box = panel.getBoundingClientRect();
		const z = Number(win.style.zIndex) || 0;
		const moved = box.left !== lastLeft || box.top !== lastTop || box.width !== lastWidth || box.height !== lastHeight || z !== lastZ;
		if(moved){
			lastLeft = box.left;
			lastTop = box.top;
			lastWidth = box.width;
			lastHeight = box.height;
			lastZ = z;
			const style = element.style;
			style.setProperty('position', 'fixed');
			style.setProperty('inset', 'auto');
			style.setProperty('left', `${box.left}px`);
			style.setProperty('top', `${box.top}px`);
			style.setProperty('width', `${box.width}px`);
			style.setProperty('height', `${box.height}px`);
			style.setProperty('transform', 'none');
			style.setProperty('clip-path', 'none');
		}
		let shown = !panel.hidden && box.width > 0 && box.height > 0 && !win.hidden;
		if(shown){
			lastCovered = false;
			for(const other of document.querySelectorAll<HTMLElement>(overlayCovers)){
				if(other === win || win.contains(other) && !other.matches(windowMenus))continue;
				if(other.hidden || !other.getClientRects().length)continue;
				const above = other.classList.contains('vo-window') ? (Number(other.style.zIndex) || 0) > z : true;
				if(above && covers(box, other.getBoundingClientRect())){
					lastCovered = true;
					break;
				}
			}
			if(lastCovered)shown = false;
		}
		if(shown !== lastShown){
			lastShown = shown;
			element.style.setProperty('visibility', shown ? 'visible' : 'hidden');
		}
		// a minimized window's frame is out of reach too, as the window is
		if(element.inert !== win.hidden)element.inert = win.hidden;
	};
	const schedule = () => {
		if(disposed || raf)return;
		raf = requestAnimationFrame(() => {
			raf = 0;
			if(!disposed)update();
		});
	};
	const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
	if(resizeObserver){
		resizeObserver.observe(panel);
		resizeObserver.observe(win);
	}
	const winObserver = new MutationObserver(schedule);
	winObserver.observe(win, { attributes: true, attributeFilter: ['style', 'hidden', 'class'] });
	const panelObserver = new MutationObserver(schedule);
	panelObserver.observe(panel, { attributes: true, attributeFilter: ['hidden', 'style', 'class'] });
	const bodyObserver = new MutationObserver(schedule);
	bodyObserver.observe(document.body, { childList: true, subtree: false });
	window.addEventListener('resize', schedule, { passive: true });
	window.addEventListener('pointerdown', schedule, { passive: true });
	window.addEventListener('pointerup', schedule, { passive: true });
	update();
	return () => {
		disposed = true;
		if(raf){
			cancelAnimationFrame(raf);
			raf = 0;
		}
		resizeObserver?.disconnect();
		winObserver.disconnect();
		panelObserver.disconnect();
		bodyObserver.disconnect();
		window.removeEventListener('resize', schedule);
		window.removeEventListener('pointerdown', schedule);
		window.removeEventListener('pointerup', schedule);
		const style = frame().style;
		for(const name of overlayProperties)style.removeProperty(name);
	};
}

function getStomp(): StompConstructor | undefined {
	return (window as Window & { StompController?: StompConstructor }).StompController;
}

function ensureStompScript(): Promise<void> {
	if (getStomp()) return Promise.resolve();
	if (controllerScriptPromise) return controllerScriptPromise;
	controllerScriptPromise = new Promise<void>((resolve, reject) => {
		const script = document.createElement('script');
		script.src = `${stompDirectory}Controller.js`;
		script.onload = () => getStomp() ? resolve() : reject(new Error('Stomp controller did not load'));
		script.onerror = () => reject(new Error('Stomp controller script is missing'));
		document.head.appendChild(script);
	}).catch((error: unknown) => {
		controllerScriptPromise = null;
		throw error;
	});
	return controllerScriptPromise;
}

function getController(): Promise<StompControllerInstance> {
	if (browserHost) return browserHost.controller();
	if (controllerPromise) return controllerPromise;
	controllerPromise = (async () => {
		if (!window.isSecureContext || !('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) {
			throw new Error('Web browsing requires HTTPS or localhost for its service worker');
		}
		await ensureStompScript();
		const Constructor = getStomp();
		if (!Constructor) throw new Error('Stomp controller is unavailable');
		const registration = await Constructor.register(stompDirectory, { assets: { serviceWorker: stompServiceWorker } });
		const controller = new Constructor({
			serviceworker: registration,
			transport: createStompTransportConfig(await resolveRelayUrl()),
			directory: stompDirectory,
			codec: 'xor',
			hosts: sharedHostsTable.toStompHostsMap(),
			loopbackHandler: sharedLoopbackRouter.createStompLoopbackHandler(sharedHostsTable),
			onOpen: (url, source) => openFromProxy(url, source),
		});
		await controller.wait();
		return controller;
	})().catch((error: unknown) => {
		controllerPromise = null;
		throw error;
	});
	return controllerPromise;
}

export function getStompController(): Promise<StompControllerInstance> {
	return getController();
}

// A fetch through the page's Stomp transport (the one the tabs use), for page code that needs a
// site that sends no CORS headers: the emulator's copy.sh disks and states. It goes to the
// transport, not the service worker (the page is not one of its clients), so the proxy's
// same-origin rules and cache do not apply, and the origin's status (206 for a Range), headers
// and streamed body come back as they are. stompFetch.ts applies `signal` as fetch () does,
// since the transport worker drops it; tooling/test-stomp-fetch.mjs holds its cases.
import { transportFetch } from './stompFetch';
import type { StompFetchInit } from './stompFetch';
import { installPortalFileInputHooks } from '../vgtk/platform/xdgPortal';

interface LibcurlGlobal {
	ready?: boolean;
	load_wasm(path: string): Promise<void>;
	set_websocket(url: string): void;
	fetch(url: string, init?: RequestInit): Promise<Response>;
}

// scripts/net/libcurl.js defines a top-level `const libcurl`, which is a global
// lexical binding rather than a property on globalThis.
declare const libcurl: LibcurlGlobal | undefined;

function getLibcurl(): LibcurlGlobal | undefined {
	const fromGlobal = (globalThis as unknown as { libcurl?: LibcurlGlobal }).libcurl;
	if (fromGlobal) return fromGlobal;
	return typeof libcurl !== 'undefined' ? libcurl : undefined;
}

let libcurlScriptPromise: Promise<void> | null = null;
let libcurlReadyPromise: Promise<LibcurlGlobal> | null = null;
let libcurlRelayUrl: string | null = null;

onRelayChange((nextUrl) => {
	if (libcurlRelayUrl && libcurlRelayUrl !== nextUrl) {
		libcurlReadyPromise = null;
		libcurlRelayUrl = null;
	}
});

function ensureLibcurlScript(): Promise<void> {
	if (getLibcurl()) return Promise.resolve();
	if (libcurlScriptPromise) return libcurlScriptPromise;
	const scriptUrl = assetUrl('/scripts/net/libcurl.js');
	libcurlScriptPromise = new Promise<void>((resolve, reject) => {
		const inject = (): void => {
			if (getLibcurl()) {
				resolve();
				return;
			}
			const script = document.createElement('script');
			script.src = scriptUrl;
			script.onload = () => (getLibcurl() ? resolve() : reject(new Error('libcurl script did not initialize')));
			script.onerror = () => reject(new Error('libcurl script is missing'));
			document.head.appendChild(script);
		};
		// index.astro loads libcurl.js with defer; wait for the existing tag if the
		// document is still parsing so we do not execute a second `const libcurl`.
		const existing = document.querySelector<HTMLScriptElement>('script[src*="scripts/net/libcurl.js"]');
		if (existing && document.readyState !== 'complete') {
			let settled = false;
			const onReady = (): void => {
				if (settled) return;
				settled = true;
				existing.removeEventListener('load', onReady);
				existing.removeEventListener('error', onError);
				document.removeEventListener('DOMContentLoaded', onReady);
				if (getLibcurl()) resolve();
				else inject();
			};
			const onError = (): void => {
				if (settled) return;
				settled = true;
				existing.removeEventListener('load', onReady);
				existing.removeEventListener('error', onError);
				document.removeEventListener('DOMContentLoaded', onReady);
				reject(new Error('libcurl script failed to load'));
			};
			existing.addEventListener('load', onReady, { once: true });
			existing.addEventListener('error', onError, { once: true });
			document.addEventListener('DOMContentLoaded', onReady, { once: true });
			return;
		}
		inject();
	}).catch((error: unknown) => {
		libcurlScriptPromise = null;
		throw error;
	});
	return libcurlScriptPromise;
}

async function ensureLibcurlFallback(): Promise<LibcurlGlobal> {
	if (!isRelayAvailable()) {
		throw new Error('Wisp relay offline');
	}
	if (!libcurlReadyPromise) {
		libcurlReadyPromise = (async () => {
			await ensureLibcurlScript();
			const lc = getLibcurl();
			if (!lc) throw new Error('libcurl fallback unavailable');
			if (!lc.ready) {
				await lc.load_wasm(assetUrl('/scripts/net/libcurl.wasm'));
			}
			const relayUrl = await resolveRelayUrl();
			if (!isRelayAvailable()) {
				throw new Error('Wisp relay offline');
			}
			libcurlRelayUrl = relayUrl;
			lc.set_websocket(relayUrl);
			return lc;
		})().catch((err: unknown) => {
			libcurlReadyPromise = null;
			libcurlRelayUrl = null;
			throw err;
		});
	}
	return libcurlReadyPromise;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function stompFetch(url: string, init: StompFetchInit = {}): Promise<Response> {
	if (!isRelayAvailable()) {
		throw new Error('Wisp relay offline');
	}
	let currentUrl = url;
	let currentInit: StompFetchInit = init;
	for (let hop = 0; hop < 6; hop++) {
		let res: Response;
		try {
			res = await transportFetch(async () => (await getController()).transport, currentUrl, currentInit);
		} catch (primaryErr) {
			if (currentInit.signal?.aborted) throw primaryErr;
			const failedRelay = getRelayUrl();
			reportRelayFailure(failedRelay);
			if (!isRelayAvailable()) {
				throw primaryErr;
			}
			try {
				const lc = await ensureLibcurlFallback();
				const fallbackInit: RequestInit = {
					method: (currentInit.method ?? 'GET').toUpperCase(),
				};
				if (currentInit.headers) fallbackInit.headers = currentInit.headers;
				if (currentInit.body != null) fallbackInit.body = currentInit.body;
				if (currentInit.signal) fallbackInit.signal = currentInit.signal;
				res = await lc.fetch(currentUrl, fallbackInit);
			} catch {
				throw primaryErr;
			}
		}
		if (REDIRECT_STATUSES.has(res.status)) {
			const loc = res.headers.get('location');
			if (loc) {
				try {
					await res.body?.cancel();
				} catch {
					// Ignore body cancel errors on redirect.
				}
				currentUrl = new URL(loc, currentUrl).href;
				if (res.status === 303 || ((res.status === 301 || res.status === 302) && (currentInit.method ?? 'GET').toUpperCase() === 'POST')) {
					currentInit = { ...currentInit, method: 'GET', body: undefined };
				}
				continue;
			}
		}
		if (!res.url) {
			try {
				Object.defineProperty(res, 'url', { value: currentUrl, configurable: true });
			} catch {
				// Ignore non-configurable url property on native Response implementations.
			}
		}
		return res;
	}
	throw new Error(`stompFetch: too many redirects for ${url}`);
}
setProxyFetch((url, init) => stompFetch(url, init));
// Expose the Stomp proxy fetch lazily on globalThis so src/electron/wispNet.ts
// stays out of the boot bundle until an Electron app is launched.
(globalThis as unknown as {
	__vibeosWispProxyFetch?: (url: string, init?: RequestInit) => Promise<Response>;
	__vibeosMountProxiedWebview?: (
		iframe: HTMLIFrameElement,
		url: string,
		isActive: () => boolean
	) => Promise<() => void>;
}).__vibeosWispProxyFetch = (url, init) => stompFetch(url, init as StompFetchInit);
(globalThis as unknown as {
	__vibeosMountProxiedWebview?: (
		iframe: HTMLIFrameElement,
		url: string,
		isActive: () => boolean
	) => Promise<() => void>;
}).__vibeosMountProxiedWebview = mountProxiedWebview;

export interface ProxiedWebviewOptions {
	cookieOrigin?: string;
	cookies?: string;
	stompOrigin?: string;
}

// External webview windows share the same Stomp controller and transport as vibeBrowser.
// A direct remote iframe would bypass the proxy and often fail to render at all.
export async function mountProxiedWebview(
	iframe: HTMLIFrameElement,
	url: string,
	isActive: () => boolean,
	options?: ProxiedWebviewOptions,
): Promise<() => void> {
	if(browserHost?.mountWebview){
		const detach = await browserHost.mountWebview(iframe, url);
		if(!isActive())detach();
		return detach;
	}
	const controller = await getController();
	if(!isActive())return () => {};
	const frame = controller.createFrame(iframe);
	const cookieOrigin = options?.cookieOrigin?.trim() || '';
	const forwardedCookies = options?.cookies?.trim() || '';
	const hookFrame = (): void => {
		try {
			if(iframe.contentWindow)installPortalFileInputHooks(iframe.contentWindow);
		} catch {
			// Cross-origin frame cannot be hooked directly.
		}
		if (cookieOrigin) {
			try {
				iframe.contentWindow?.postMessage(
					{
						type: 'vibeos-stomp-cookie-sync',
						origin: cookieOrigin,
						cookies: forwardedCookies,
						stompOrigin: options?.stompOrigin || 'https://stomp.fracit.al',
					},
					'*',
				);
			} catch {
				// Ignore postMessage failure before frame origin settles.
			}
		}
	};
	iframe.addEventListener('load', hookFrame);
	let detached = false;
	const detach = (): void => {
		if(detached)return;
		detached = true;
		iframe.removeEventListener('load', hookFrame);
		const index = controller.frames.indexOf(frame);
		if(index !== -1)controller.frames.splice(index, 1);
	};
	try {
		await frame.go(url);
		if(!isActive())detach();
		return detach;
	}catch(error) {
		detach();
		throw error;
	}
}

function resolveAddress(text: string): string | null {
	const input = text.trim();
	if (!input) return null;
	if (/^about:(?:blank|srcdoc)$/i.test(input)) return input.toLowerCase();
	if (/^https?:\/\//i.test(input)) {
		try {
			const url = new URL(input);
			return /^https?:$/.test(url.protocol) ? url.href : null;
		} catch {
			return null;
		}
	}
	if (input.startsWith('/')) return new URL(input, location.origin).href;
	if (/^(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(input)) return `http://${input}`;
	if (/^[^\s/]+\.[^\s]+(?::\d+)?(?:\/\S*)?$/i.test(input)) return `https://${input}`;
	return `https://duckduckgo.com/?q=${encodeURIComponent(input)}`;
}

interface BrowserTab {
	id: number;
	button: HTMLElement;
	label: HTMLElement;
	icon: HTMLElement;
	close: HTMLElement;
	panel: HTMLElement;
	iframe: HTMLIFrameElement;
	home: HTMLElement;
	errorPage: HTMLElement;
	frame: StompFrame | null;
	owner: StompControllerInstance | null;
	runner: RunnerTabState | null;
	connection: Promise<StompFrame | null> | null;
	frameNavigate: EventListener | null;
	frameLoad: EventListener | null;
	bridgeLoad: EventListener | null;
	innerDocument: Document | null;
	url: string | null;
	title: string;
	favicon: string;
	request: number;
	metadataRequest: number;
	lastMetadataUrl: string | null;
	metadataTimer: number;
	closed: boolean;
	pinned: boolean;
	// the host's tab this one shows (an embedded desktop), and what stops following it
	host: HostTab | null;
	unbindHost: (() => void) | null;
}

// (a function: the host names its files only once it boots the desktop, after this module loaded)
const browserFallbackIcon = (): string => iconUrl('apps/16/internet-web-browser.png');
let nextBrowserTabId = 0;

const bookmarkIcon = (bookmark: BrowserBookmark): string => {
	try {
		if(/(^|\.)youtube\.com$/i.test(new URL(bookmark.url).hostname))return assetUrl('/icons/youtube.svg');
	}catch {
		// Keep the bookmarked favicon if its URL is no longer parsable.
	}
	return bookmark.icon;
};

function tabDocument(tab: BrowserTab): Document | null {
	try {
		return tab.iframe.contentDocument?.body ? tab.iframe.contentDocument : null;
	} catch {
		return null;
	}
}

function siteIcon(value: unknown, pageUrl: string): string {
	if (typeof value !== 'string' || !value.trim()) return browserFallbackIcon();
	try {
		if (value.startsWith(assetUrl('/tango/')) || value.startsWith(assetUrl('/stomp-bookmarks/icons/'))) return value;
		if (value.startsWith('/tango/') || value.startsWith('/stomp-bookmarks/icons/')) return assetUrl(value);
		if (/^(?:apps|actions|status|mimetypes)\//.test(value)) return iconUrl(value);
		if (/^data:image\/(?:png|jpeg|jpg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon)(?:;charset=[^;,]+)?(?:;base64)?,/i.test(value)) return value;
		const parsed = new URL(value, pageUrl);
		return /^https?:$/.test(parsed.protocol) ? parsed.href : browserFallbackIcon();
	} catch {
		return browserFallbackIcon();
	}
}

function createOmniboxSvg(paths: readonly string[]): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', '15');
	svg.setAttribute('height', '15');
	svg.setAttribute('aria-hidden', 'true');
	for (const d of paths) {
		const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', d);
		svg.append(path);
	}
	return svg;
}

// Monitor with a downward install arrow (Chrome omnibox install icon).
const createInstallAppIcon = (): SVGSVGElement => createOmniboxSvg([
	'M12.5 2.5h1a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h2',
	'M5.5 13.5h5',
	'M8 11.5v2',
	'M8 2v5.5',
	'M5.75 5.5L8 7.75 10.25 5.5',
]);

// App window with an open-in-window arrow (shown when site is already installed).
const createOpenAppIcon = (): SVGSVGElement => createOmniboxSvg([
	'M13.5 9v3.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1H7',
	'M9.5 2.5h4v4',
	'M13.5 2.5L7.5 8.5',
]);

const AUSTRALIS_START_TITLE = 'vibeBrowser Start Page';
const READING_LIST_KEY = 'vibeos-browser-reading-list';

interface ReadingListItem {
	url: string;
	title: string;
	icon: string;
}

interface HistoryEntry {
	url: string;
	title: string;
	icon: string;
	time: number;
}

function loadReadingList(): ReadingListItem[] {
	try {
		const raw = localStorage.getItem(READING_LIST_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(
			(item): item is ReadingListItem =>
				!!item && typeof item.url === 'string' && typeof item.title === 'string' && typeof item.icon === 'string',
		);
	} catch {
		return [];
	}
}

function saveReadingList(items: ReadingListItem[]): void {
	try {
		localStorage.setItem(READING_LIST_KEY, JSON.stringify(items.slice(0, 50)));
	} catch {
		// Ignore storage quota or privacy restrictions.
	}
}

const foxFaviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs><radialGradient id="g" cx="42%" cy="32%" r="60%"><stop offset="0%" stop-color="#45c8ff"/><stop offset="55%" stop-color="#1465c0"/><stop offset="100%" stop-color="#082e6e"/></radialGradient><linearGradient id="f" x1="15%" y1="10%" x2="85%" y2="90%"><stop offset="0%" stop-color="#ff9d1c"/><stop offset="45%" stop-color="#f25711"/><stop offset="100%" stop-color="#c92409"/></linearGradient><linearGradient id="t" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#fff478"/><stop offset="55%" stop-color="#ffab1a"/><stop offset="100%" stop-color="#ea4d0e"/></linearGradient></defs><circle cx="16.5" cy="15.5" r="11.5" fill="url(#g)"/><path d="M10.5 6.5c-4.5 3-6.5 8.8-4.7 14.3 2 6.1 8.4 9.6 14.7 8.1 5.6-1.3 9.2-6.5 8.8-12.2-.3-4.1-2.5-7.6-5.8-9.5 1.8 3.2 2.1 7.2.4 10.6-1.9 3.7-6.1 5.8-10.3 4.8-3.2-.8-5.3-3.6-5.1-6.9.2-2.8 1.9-5.2 4.5-6.1-1.3-.3-2.6-.1-3.7.5.4-1.4 1.1-2.7 1.2-3.6z" fill="url(#f)"/><path d="M23.2 6.8c2.4 2.4 3.8 5.9 3.2 9.6-.7 4.4-4 7.7-8.1 8.6 3.8-1.9 5.9-5.8 5.4-10.1-.3-2.9-1.4-5.7-.5-8.1z" fill="url(#t)"/><path d="M9.8 6.4l1.9 3.6 3.4-.9c1.2.4 2 1.3 2.4 2.3-1.4.4-2.8.8-3.8 1.8-1.1 1.1-1.6 2.5-1.3 4 .5 2.1 2.5 3.4 4.6 3.1 1.3-.2 2.4-.8 3.2-1.7-1.1.2-2.2 0-3.1-.7-.8-.6-1.2-1.5-1.1-2.5.1-1 .8-1.8 1.8-2.1 1-.3 2.1-.1 2.9.6-.2-2.1-1.3-4.1-3.2-5.1-1.2-.7-2.6-.9-4-.7L9.8 6.4z" fill="#ff7c18"/></svg>`;
const foxFaviconDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(foxFaviconSvg)}`;

function createSvgIcon(viewBox: string, markup: string, size = 16, className?: string): SVGSVGElement {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', viewBox);
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('aria-hidden', 'true');
	if (className) svg.setAttribute('class', className);
	svg.innerHTML = markup;
	return svg;
}

const createBackIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M13.5 8H4.2M8.2 3.8L3.7 8l4.5 4.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
	16,
);

const createForwardIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M2.5 8h9.3M7.8 3.8L12.3 8l-4.5 4.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
	16,
);

const createReloadIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M12.6 8a4.6 4.6 0 1 1-1.2-3.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><path d="M11.6 2.5v3.2H8.4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
	14,
);

const createStopIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
	14,
);

const createSearchGlassIcon = (size = 14): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<circle cx="6.7" cy="6.7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.1 10.1l3.6 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
	size,
);

const createGoArrowIcon = (size = 14): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M3 8h9.2M8.6 4.4L12.4 8l-3.8 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
	size,
);

const createStarIcon = (filled: boolean): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	filled
		? '<path d="M8 1.6l1.95 4.1 4.55.6-3.32 3.16.82 4.54L8 11.8l-4 2.2.82-4.54L1.5 6.3l4.55-.6z" fill="currentColor" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/>'
		: '<path d="M8 1.9l1.85 3.9 4.35.58-3.16 3.02.78 4.32L8 11.64l-3.82 2.08.78-4.32L1.8 6.38l4.35-.58z" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>',
	16,
);

const createBookmarksMenuIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<rect x="2.2" y="2.5" width="11.6" height="11" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.5 2.5v11M7.6 5.6h4.2M7.6 8.2h4.2M7.6 10.8h3.1" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
	16,
);

const createDownloadsIcon = (size = 16): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M8 2.2v7.6M4.7 7.1L8 10.5l3.3-3.4M3 13.2h10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
	size,
);

const createHomeIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M2 7.8L8 2.6l6 5.2v5.7a.6.6 0 0 1-.6.6H9.8V9.8H6.2v4.3H2.6a.6.6 0 0 1-.6-.6z" fill="currentColor"/>',
	16,
);

const createPocketIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M2.4 3.2h11.2a.9.9 0 0 1 .9.9v3.6c0 3.7-2.9 6.5-6.5 6.5S1.5 11.4 1.5 7.7V4.1a.9.9 0 0 1 .9-.9z" fill="currentColor"/><path d="M5.1 6.7L8 9.6l2.9-2.9" fill="none" stroke="#f0f0f0" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
	16,
);

const createHamburgerIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<path d="M2.5 4h11M2.5 8h11M2.5 12h11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
	16,
);

const createPadlockIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<rect x="3.5" y="7" width="9" height="6.8" rx="1.2" fill="#4f9446"/><path d="M5.4 7V5.1a2.6 2.6 0 0 1 5.2 0V7" fill="none" stroke="#4f9446" stroke-width="1.6" stroke-linecap="round"/>',
	14,
);

const createInfoIcon = (): SVGSVGElement => createSvgIcon(
	'0 0 16 16',
	'<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 7.2v3.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="8" cy="4.9" r="0.9" fill="currentColor"/>',
	14,
);

let nextStartLogoId = 0;

function createVibeBrowserLogo(): SVGSVGElement {
	const id = ++nextStartLogoId;
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 180 180');
	svg.setAttribute('width', '156');
	svg.setAttribute('height', '156');
	svg.setAttribute('class', 'vibe-australis-logo');
	svg.setAttribute('aria-hidden', 'true');
	svg.innerHTML = [
		'<defs>',
		`<radialGradient id="vb-shadow-${id}" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="rgba(0,0,0,0.22)"/><stop offset="70%" stop-color="rgba(0,0,0,0.06)"/><stop offset="100%" stop-color="rgba(0,0,0,0)"/></radialGradient>`,
		`<radialGradient id="vb-ring-${id}" cx="35%" cy="25%" r="72%"><stop offset="0%" stop-color="#3b82f6"/><stop offset="55%" stop-color="#1d4ed8"/><stop offset="100%" stop-color="#0f172a"/></radialGradient>`,
		`<linearGradient id="vb-needle-${id}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#e0f2fe"/></linearGradient>`,
		'</defs>',
		`<ellipse cx="90" cy="164" rx="52" ry="7" fill="url(#vb-shadow-${id})"/>`,
		`<circle cx="90" cy="88" r="64" fill="url(#vb-ring-${id})"/>`,
		'<circle cx="90" cy="88" r="54" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="2"/>',
		'<ellipse cx="90" cy="88" rx="28" ry="54" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="1.5"/>',
		'<line x1="36" y1="88" x2="144" y2="88" stroke="rgba(255,255,255,0.18)" stroke-width="1.5"/>',
		`<path d="M58 62 L90 124 L122 62 L106 62 L90 95 L74 62 Z" fill="url(#vb-needle-${id})"/>`,
		'<circle cx="90" cy="52" r="5" fill="#7dd3fc"/>',
	].join('');
	return svg;
}

function createStartSnippetIcon(): SVGSVGElement {
	return createSvgIcon(
		'0 0 36 40',
		'<path d="M4 2h28a2.5 2.5 0 0 1 2.5 2.5v23A2.5 2.5 0 0 1 32 30H23.5L18 37.5 12.5 30H4a2.5 2.5 0 0 1-2.5-2.5v-23A2.5 2.5 0 0 1 4 2z" fill="#3299dd"/><path d="M18 7.5L8.5 16h2.6v8.5h13.8V16h2.6L18 7.5z" fill="#ffffff"/><circle cx="15.2" cy="17.3" r="1.15" fill="#3299dd"/><circle cx="20.8" cy="17.3" r="1.15" fill="#3299dd"/><path d="M14.6 20.5c1 1.6 2.2 2.2 3.4 2.2s2.4-.6 3.4-2.2" fill="none" stroke="#3299dd" stroke-width="1.5" stroke-linecap="round"/>',
		32,
		'vibe-australis-snippet-icon',
	);
}

const createLauncherSvg = (kind: 'downloads' | 'bookmarks' | 'history' | 'addons' | 'sync' | 'options' | 'restore'): SVGSVGElement => {
	switch (kind) {
		case 'downloads':
			return createSvgIcon('0 0 32 32', '<path d="M12.5 5h7v10h5.2L16 24.5 7.3 15h5.2z" fill="currentColor"/><rect x="6" y="26" width="20" height="2.6" rx="1" fill="currentColor"/>', 30);
		case 'bookmarks':
			return createSvgIcon('0 0 32 32', '<path d="M16 4.2l3.6 7.4 8.2 1.1-6 5.8 1.5 8.1L16 22.7l-7.3 3.9 1.5-8.1-6-5.8 8.2-1.1z" fill="currentColor"/>', 30);
		case 'history':
			return createSvgIcon('0 0 32 32', '<circle cx="16" cy="16" r="11" fill="none" stroke="currentColor" stroke-width="2.8"/><path d="M16 9.5V16l4.6 3.2" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>', 30);
		case 'addons':
			return createSvgIcon('0 0 32 32', '<path d="M13.5 5.5a2.6 2.6 0 1 1 5 0v2h4.2a1.3 1.3 0 0 1 1.3 1.3v4.2h2a2.6 2.6 0 1 1 0 5h-2v4.7a1.3 1.3 0 0 1-1.3 1.3h-4.7v-2a2.6 2.6 0 1 0-5 0v2H8.3A1.3 1.3 0 0 1 7 22.7v-4.7h2a2.6 2.6 0 1 0 0-5H7V8.8a1.3 1.3 0 0 1 1.3-1.3h5.2z" fill="currentColor"/>', 30);
		case 'sync':
			return createSvgIcon('0 0 32 32', '<path d="M23.5 12.2A8.5 8.5 0 0 0 9.4 10.6M8.5 19.8a8.5 8.5 0 0 0 14.1 1.6" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/><path d="M24.2 7.5v5.3h-5.3M7.8 24.5v-5.3h5.3" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>', 30);
		case 'options':
			return createSvgIcon('0 0 32 32', '<path d="M13.6 4.5h4.8l.8 3.1a9 9 0 0 1 2.2.9l2.7-1.7 3.4 3.4-1.7 2.7c.4.7.7 1.4.9 2.2l3.1.8v4.8l-3.1.8a9 9 0 0 1-.9 2.2l1.7 2.7-3.4 3.4-2.7-1.7c-.7.4-1.4.7-2.2.9l-.8 3.1h-4.8l-.8-3.1a9 9 0 0 1-2.2-.9l-2.7 1.7-3.4-3.4 1.7-2.7a9 9 0 0 1-.9-2.2l-3.1-.8v-4.8l3.1-.8c.2-.8.5-1.5.9-2.2L4.5 10.2l3.4-3.4 2.7 1.7c.7-.4 1.4-.7 2.2-.9zM16 11.6a4.4 4.4 0 1 0 0 8.8 4.4 4.4 0 0 0 0-8.8z" fill="currentColor" fill-rule="evenodd"/>', 30);
		case 'restore':
			return createSvgIcon('0 0 36 36', '<circle cx="18" cy="18" r="15.5" fill="none" stroke="currentColor" stroke-width="3"/><path d="M11.6 14.6a7.5 7.5 0 1 1-.3 6.3" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"/><path d="M9.8 10.4v5.1h5.1" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>', 36);
	}
};

function createAustralisNavButton(label: string, icon: SVGSVGElement, extraClass = ''): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = extraClass ? `vibe-browser-nav ${extraClass}` : 'vibe-browser-nav';
	button.title = label;
	button.setAttribute('aria-label', label);
	button.append(icon);
	return button;
}

let cachedInstalledList: InstalledSite[] | null = null;
const invalidateInstalledCache = (): void => {
	cachedInstalledList = null;
};
const getCachedInstalledSites = (): InstalledSite[] => {
	if (!cachedInstalledList) cachedInstalledList = installedSites();
	return cachedInstalledList;
};

function findInstalledForUrl(current: string | null): InstalledSite | null {
	if (!current || !/^https?:\/\//i.test(current)) return null;
	let normalized: string;
	try {
		normalized = normalizedSiteUrl(current);
	} catch {
		return null;
	}
	const sites = getCachedInstalledSites();
	const exactPwa = sites.find((item) => item.kind === 'pwa' && (item.url === normalized || item.startUrl === normalized));
	if (exactPwa) return exactPwa;
	const exactAny = sites.find((item) => item.url === normalized || item.startUrl === normalized);
	if (exactAny) return exactAny;
	try {
		const origin = new URL(normalized).origin;
		return sites.find((item) => item.kind === 'pwa' && new URL(item.startUrl || item.url).origin === origin) ?? null;
	} catch {
		return null;
	}
}

// A network failure replaces the failed tab content; it is not an overlay.
export function browserErrorPage(url: string | null, message: string): HTMLElement {
	const page = document.createElement('section');
	page.className = 'vibe-browser-error-page';
	const heading = document.createElement('h1');
	heading.textContent = 'Could not load page';
	const address = document.createElement('p');
	address.className = 'vibe-browser-error-url';
	address.textContent = url ?? '';
	address.hidden = !url;
	const detail = document.createElement('p');
	detail.textContent = message;
	page.append(heading, address, detail);
	return page;
}

export function launchBrowser(api: DesktopAPI, url?: string, options: LaunchOptions = {}): DesktopWindow {
	openFromProxy = (target, source) => {
		const opener = source ? frameOpeners.get(source) : undefined;
		if (opener) {
			opener(target);
			return;
		}
		for (const browser of [...browserWindows].reverse()) {
			if (browser.element.classList.contains('vo-active')) {
				browser.openTab(target);
				return;
			}
		}
		api.openBrowser(target);
	};
	const bounds = options.bounds;
	const opened = api.openWindow({
		title: 'vibeBrowser',
		appId: 'browser',
		icon: 'apps/24/internet-web-browser.png',
		chrome: true,
		width: bounds?.width ?? 900,
		// the window adds its 20px of frame to the height asked for
		height: bounds ? bounds.height - 20 : 600,
		...(bounds ? {x: bounds.x, y: bounds.y} : {position: 'center' as const}),
		minWidth: 360,
		minHeight: 220,
		render: (win) => {
			const root = document.createElement('div');
			root.className = 'vibe-browser';

			// Classic Alt-togglable menu bar, hidden by default.
			const menuBar = document.createElement('div');
			menuBar.className = 'vibe-browser-menubar';
			menuBar.setAttribute('role', 'menubar');
			menuBar.setAttribute('aria-label', 'Browser menu');
			menuBar.hidden = true;
			const menuBarItems: Array<{ key: string; id: string; html: string; button: HTMLButtonElement }> = [];
			const menuBarDefs: Array<{ key: string; id: string; html: string }> = [
				{ key: 'f', id: 'file', html: '<u>F</u>ile' },
				{ key: 'e', id: 'edit', html: '<u>E</u>dit' },
				{ key: 'v', id: 'view', html: '<u>V</u>iew' },
				{ key: 's', id: 'history', html: 'Hi<u>s</u>tory' },
				{ key: 'b', id: 'bookmarks', html: '<u>B</u>ookmarks' },
				{ key: 't', id: 'tools', html: '<u>T</u>ools' },
				{ key: 'h', id: 'help', html: '<u>H</u>elp' },
			];
			for (const def of menuBarDefs) {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vibe-browser-menubar-item';
				btn.setAttribute('role', 'menuitem');
				btn.setAttribute('aria-haspopup', 'menu');
				btn.setAttribute('aria-expanded', 'false');
				btn.dataset.menuId = def.id;
				btn.innerHTML = def.html;
				menuBar.append(btn);
				menuBarItems.push({ ...def, button: btn });
			}
			const menuBarDropdown = document.createElement('div');
			menuBarDropdown.className = 'vibe-browser-menubar-dropdown';
			menuBarDropdown.setAttribute('role', 'menu');
			menuBarDropdown.hidden = true;

			const tabStrip = document.createElement('div');
			tabStrip.className = 'vibe-browser-tabstrip';
			tabStrip.title = 'Drag a tab out to detach it, or drag empty space to move or combine browser windows';
			const tabArea = document.createElement('div');
			tabArea.className = 'vibe-browser-tab-area';
			const tabList = document.createElement('div');
			tabList.className = 'vibe-browser-tablist chrome-tabs';
			const tabContent = document.createElement('div');
			tabContent.className = 'chrome-tabs-content';
			tabContent.setAttribute('role', 'tablist');
			tabContent.setAttribute('aria-label', 'Browser tabs');
			tabList.append(tabContent);
			const add = document.createElement('button');
			add.type = 'button';
			add.className = 'vibe-browser-new-tab';
			add.textContent = '+';
			add.title = 'Open a new tab (Ctrl+T)';
			add.setAttribute('aria-label', 'New tab');
			tabArea.append(tabList, add);
			// Reuse the exact window-manager controls, rather than create browser buttons.
			win.controls.dataset.noWindowDrag = 'true';
			tabStrip.append(tabArea, win.controls);
			const stopDrag = win.bindTitlebar(tabStrip);

			const toolbar = document.createElement('form');
			toolbar.className = 'vibe-browser-toolbar';
			const back = createAustralisNavButton('Go back one page (Alt+Left)', createBackIcon(), 'vibe-browser-back');
			const forward = createAustralisNavButton('Go forward one page (Alt+Right)', createForwardIcon(), 'vibe-browser-forward');
			forward.hidden = true;

			const omnibox = document.createElement('div');
			omnibox.className = 'vibe-browser-omnibox';
			const identityBadge = document.createElement('button');
			identityBadge.type = 'button';
			identityBadge.className = 'vibe-browser-identity is-brand';
			identityBadge.title = 'vibeBrowser Start Page';
			identityBadge.setAttribute('aria-label', 'Site identity');
			const address = document.createElement('input');
			address.type = 'text';
			address.className = 'vibe-browser-address';
			address.autocomplete = 'off';
			address.spellcheck = false;
			address.placeholder = 'Search or enter address';
			address.setAttribute('aria-label', 'Search or enter address');
			const installAppBtn = document.createElement('button');
			installAppBtn.type = 'button';
			installAppBtn.className = 'vibe-browser-install-btn';
			installAppBtn.hidden = true;
			installAppBtn.setAttribute('aria-haspopup', 'dialog');
			installAppBtn.setAttribute('aria-expanded', 'false');
			installAppBtn.append(createInstallAppIcon());
			const reload = document.createElement('button');
			reload.type = 'button';
			reload.className = 'vibe-browser-url-reload';
			reload.title = 'Reload current page (Ctrl+R)';
			reload.setAttribute('aria-label', 'Reload');
			reload.append(createReloadIcon());
			const installPopover = document.createElement('div');
			installPopover.className = 'vibe-browser-install-popover';
			installPopover.setAttribute('role', 'dialog');
			installPopover.setAttribute('aria-label', 'Install app');
			installPopover.hidden = true;
			const installTitle = document.createElement('div');
			installTitle.className = 'vibe-browser-install-title';
			installTitle.textContent = 'Install app?';
			const installBody = document.createElement('div');
			installBody.className = 'vibe-browser-install-body';
			const installIcon = document.createElement('img');
			installIcon.className = 'vibe-browser-install-icon';
			installIcon.width = 36;
			installIcon.height = 36;
			installIcon.alt = '';
			installIcon.draggable = false;
			installIcon.onerror = () => {
				installIcon.onerror = null;
				installIcon.src = browserFallbackIcon();
			};
			const installFields = document.createElement('div');
			installFields.className = 'vibe-browser-install-fields';
			const installName = document.createElement('input');
			installName.type = 'text';
			installName.className = 'vibe-browser-install-name';
			installName.maxLength = 120;
			installName.placeholder = 'App name';
			installName.setAttribute('aria-label', 'App name');
			const installUrl = document.createElement('div');
			installUrl.className = 'vibe-browser-install-url';
			installFields.append(installName, installUrl);
			installBody.append(installIcon, installFields);
			const installError = document.createElement('div');
			installError.className = 'vibe-browser-install-error';
			installError.setAttribute('role', 'alert');
			installError.hidden = true;
			const installActions = document.createElement('div');
			installActions.className = 'vibe-browser-install-actions';
			const installCancel = document.createElement('button');
			installCancel.type = 'button';
			installCancel.className = 'vibe-browser-install-cancel';
			installCancel.textContent = 'Cancel';
			const installConfirm = document.createElement('button');
			installConfirm.type = 'button';
			installConfirm.className = 'vibe-browser-install-confirm';
			installConfirm.textContent = 'Install';
			installActions.append(installCancel, installConfirm);
			installPopover.append(installTitle, installBody, installError, installActions);
			omnibox.append(identityBadge, address, installAppBtn, reload, installPopover);

			// Separate Australis Search Bar
			const searchBox = document.createElement('div');
			searchBox.className = 'vibe-browser-searchbox';
			const searchIconWrap = document.createElement('span');
			searchIconWrap.className = 'vibe-browser-search-icon';
			searchIconWrap.append(createSearchGlassIcon(13));
			const searchInput = document.createElement('input');
			searchInput.type = 'text';
			searchInput.className = 'vibe-browser-search-input';
			searchInput.autocomplete = 'off';
			searchInput.spellcheck = false;
			searchInput.placeholder = 'Search';
			searchInput.setAttribute('aria-label', 'Search the web');
			const searchGoBtn = document.createElement('button');
			searchGoBtn.type = 'button';
			searchGoBtn.className = 'vibe-browser-search-go';
			searchGoBtn.title = 'Search';
			searchGoBtn.setAttribute('aria-label', 'Search');
			searchGoBtn.append(createGoArrowIcon(13));
			searchBox.append(searchIconWrap, searchInput, searchGoBtn);

			// Right Toolbar Icons (exact Australis order)
			const rightActions = document.createElement('div');
			rightActions.className = 'vibe-browser-actions';
			const bookmarkSplit = document.createElement('div');
			bookmarkSplit.className = 'vibe-browser-bookmarks-split';
			const star = document.createElement('button');
			star.type = 'button';
			star.className = 'vibe-browser-star vibe-browser-action-btn';
			star.title = 'Bookmark this page (Ctrl+D)';
			star.setAttribute('aria-label', 'Bookmark this page');
			star.append(createStarIcon(false));
			const bookmarksBtn = document.createElement('button');
			bookmarksBtn.type = 'button';
			bookmarksBtn.className = 'vibe-browser-action-btn vibe-browser-bookmarks-btn';
			bookmarksBtn.title = 'Display your bookmarks';
			bookmarksBtn.setAttribute('aria-label', 'Display your bookmarks');
			bookmarksBtn.setAttribute('aria-haspopup', 'menu');
			bookmarksBtn.setAttribute('aria-expanded', 'false');
			bookmarksBtn.append(createBookmarksMenuIcon());
			bookmarkSplit.append(star, bookmarksBtn);

			const downloadsBtn = document.createElement('button');
			downloadsBtn.type = 'button';
			downloadsBtn.className = 'vibe-browser-action-btn';
			downloadsBtn.title = 'Display the progress of ongoing downloads';
			downloadsBtn.setAttribute('aria-label', 'Downloads');
			downloadsBtn.append(createDownloadsIcon(16));

			const homeBtn = document.createElement('button');
			homeBtn.type = 'button';
			homeBtn.className = 'vibe-browser-action-btn';
			homeBtn.title = 'Home (Alt+Home)';
			homeBtn.setAttribute('aria-label', 'Home');
			homeBtn.append(createHomeIcon());

			const pocketBtn = document.createElement('button');
			pocketBtn.type = 'button';
			pocketBtn.className = 'vibe-browser-action-btn vibe-browser-pocket-btn';
			pocketBtn.title = 'Save to Reading List';
			pocketBtn.setAttribute('aria-label', 'Reading List');
			pocketBtn.append(createPocketIcon());

			const toolbarSep = document.createElement('span');
			toolbarSep.className = 'vibe-browser-toolbar-sep';
			toolbarSep.setAttribute('aria-hidden', 'true');

			const menuWrap = document.createElement('div');
			menuWrap.className = 'vibe-browser-menu-wrap';
			const menuToggle = document.createElement('button');
			menuToggle.type = 'button';
			menuToggle.className = 'vibe-browser-menu-toggle vibe-browser-action-btn';
			menuToggle.title = 'Open menu';
			menuToggle.setAttribute('aria-label', 'Open menu');
			menuToggle.setAttribute('aria-haspopup', 'menu');
			menuToggle.setAttribute('aria-expanded', 'false');
			menuToggle.append(createHamburgerIcon());

			// Australis 3-column Hamburger Panel Menu
			const menu = document.createElement('div');
			menu.className = 'vibe-browser-menu vibe-australis-panel';
			menu.setAttribute('role', 'menu');
			menu.hidden = true;

			const editRow = document.createElement('div');
			editRow.className = 'vibe-australis-panel-row';
			const editLabel = document.createElement('span');
			editLabel.className = 'vibe-australis-panel-row-label';
			editLabel.textContent = 'Edit';
			const editGroup = document.createElement('div');
			editGroup.className = 'vibe-australis-panel-segmented';
			const panelCut = document.createElement('button');
			panelCut.type = 'button';
			panelCut.textContent = 'Cut';
			panelCut.title = 'Cut';
			const panelCopy = document.createElement('button');
			panelCopy.type = 'button';
			panelCopy.textContent = 'Copy';
			panelCopy.title = 'Copy';
			const panelPaste = document.createElement('button');
			panelPaste.type = 'button';
			panelPaste.textContent = 'Paste';
			panelPaste.title = 'Paste';
			editGroup.append(panelCut, panelCopy, panelPaste);
			editRow.append(editLabel, editGroup);

			const zoomRow = document.createElement('div');
			zoomRow.className = 'vibe-australis-panel-row';
			const zoomLabel = document.createElement('span');
			zoomLabel.className = 'vibe-australis-panel-row-label';
			zoomLabel.textContent = 'Zoom';
			const zoomGroup = document.createElement('div');
			zoomGroup.className = 'vibe-australis-panel-segmented';
			const panelZoomOut = document.createElement('button');
			panelZoomOut.type = 'button';
			panelZoomOut.textContent = '-';
			panelZoomOut.title = 'Zoom Out (Ctrl+-)';
			const panelZoomReset = document.createElement('button');
			panelZoomReset.type = 'button';
			panelZoomReset.className = 'vibe-australis-zoom-value';
			panelZoomReset.textContent = '100%';
			panelZoomReset.title = 'Reset Zoom (Ctrl+0)';
			const panelZoomIn = document.createElement('button');
			panelZoomIn.type = 'button';
			panelZoomIn.textContent = '+';
			panelZoomIn.title = 'Zoom In (Ctrl++)';
			zoomGroup.append(panelZoomOut, panelZoomReset, panelZoomIn);
			zoomRow.append(zoomLabel, zoomGroup);

			const panelGrid = document.createElement('div');
			panelGrid.className = 'vibe-australis-panel-grid';
			const makePanelTile = (label: string, iconSvg: SVGSVGElement, onClick: () => void): HTMLButtonElement => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vibe-australis-panel-tile';
				btn.setAttribute('role', 'menuitem');
				const span = document.createElement('span');
				span.textContent = label;
				btn.append(iconSvg, span);
				btn.addEventListener('click', onClick);
				return btn;
			};

			const installStomp = document.createElement('button');
			installStomp.type = 'button';
			installStomp.className = 'vibe-australis-panel-action';
			installStomp.textContent = 'Install STomp app';
			installStomp.setAttribute('role', 'menuitem');
			const installPwa = document.createElement('button');
			installPwa.type = 'button';
			installPwa.className = 'vibe-australis-panel-action';
			installPwa.textContent = 'Install PWA';
			installPwa.setAttribute('role', 'menuitem');
			const external = document.createElement('button');
			external.type = 'button';
			external.className = 'vibe-australis-panel-action';
			external.textContent = 'Open in browser';
			external.setAttribute('role', 'menuitem');
			const panelActionsRow = document.createElement('div');
			panelActionsRow.className = 'vibe-australis-panel-actions';
			panelActionsRow.append(installStomp, installPwa, external);

			const installedSection = document.createElement('div');
			installedSection.className = 'vibe-browser-installed-section';
			const installedHeading = document.createElement('div');
			installedHeading.className = 'vibe-browser-menu-heading';
			installedHeading.textContent = 'Installed Apps';
			const installedList = document.createElement('div');
			installedList.className = 'vibe-browser-installed-list';
			installedList.setAttribute('role', 'group');
			installedList.setAttribute('aria-label', 'Installed Apps');
			installedSection.append(installedHeading, installedList);
			const menuStatus = document.createElement('div');
			menuStatus.className = 'vibe-browser-menu-status';
			menuStatus.setAttribute('role', 'status');
			menuStatus.hidden = true;

			const panelFooter = document.createElement('div');
			panelFooter.className = 'vibe-australis-panel-footer';
			const panelCustomize = document.createElement('button');
			panelCustomize.type = 'button';
			panelCustomize.className = 'vibe-australis-panel-customize';
			panelCustomize.textContent = 'Customize';
			const panelHelp = document.createElement('button');
			panelHelp.type = 'button';
			panelHelp.className = 'vibe-australis-panel-footer-icon';
			panelHelp.textContent = '?';
			panelHelp.title = 'Help';
			const panelQuit = document.createElement('button');
			panelQuit.type = 'button';
			panelQuit.className = 'vibe-australis-panel-footer-icon';
			panelQuit.title = 'Close browser window';
			panelQuit.append(createSvgIcon('0 0 16 16', '<path d="M8 2.2v5.2M5.1 4.2a4.8 4.8 0 1 0 5.8 0" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>', 14));
			panelFooter.append(panelCustomize, panelHelp, panelQuit);

			menu.append(editRow, zoomRow, panelGrid, panelActionsRow, installedSection, menuStatus, panelFooter);
			if (browserHost) {
				installStomp.hidden = true;
				installPwa.hidden = true;
				installedSection.hidden = true;
			}
			menuWrap.append(menuToggle, menu);
			rightActions.append(bookmarkSplit, downloadsBtn, homeBtn, pocketBtn, toolbarSep, menuWrap);
			toolbar.append(back, forward, omnibox, searchBox, rightActions);

			const bookmarksBar = document.createElement('div');
			bookmarksBar.className = 'vibe-browser-bookmarks';
			bookmarksBar.setAttribute('aria-label', 'Bookmarks');
			bookmarksBar.hidden = true;
			// Entries that do not fit whole are hidden and listed by a chevron menu at the right end.
			const bookmarkItems = document.createElement('div');
			bookmarkItems.className = 'vibe-browser-bookmark-items';
			const bookmarkOverflow = document.createElement('button');
			bookmarkOverflow.type = 'button';
			bookmarkOverflow.className = 'vibe-browser-bookmarks-overflow';
			bookmarkOverflow.title = 'Show more bookmarks';
			bookmarkOverflow.setAttribute('aria-label', 'Menu containing hidden bookmarks');
			bookmarkOverflow.setAttribute('aria-haspopup', 'menu');
			bookmarkOverflow.setAttribute('aria-expanded', 'false');
			bookmarkOverflow.hidden = true;
			const chevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
			chevron.setAttribute('viewBox', '0 0 16 16');
			chevron.setAttribute('aria-hidden', 'true');
			const chevronPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
			chevronPath.setAttribute('d', 'M3.5 4l4 4-4 4M8.5 4l4 4-4 4');
			chevron.append(chevronPath);
			bookmarkOverflow.append(chevron);
			bookmarksBar.append(bookmarkItems, bookmarkOverflow);
			const bookmarkMenu = document.createElement('div');
			bookmarkMenu.className = 'vibe-browser-tab-menu vibe-browser-bookmark-menu vgtk-theme';
			bookmarkMenu.setAttribute('role', 'menu');
			bookmarkMenu.setAttribute('aria-label', 'Hidden bookmarks');
			bookmarkMenu.hidden = true;
			const display = document.createElement('div');
			display.className = 'vibe-browser-display';

			// Inline Find Bar (Ctrl+F)
			const findBar = document.createElement('div');
			findBar.className = 'vibe-browser-findbar';
			findBar.hidden = true;
			const findClose = document.createElement('button');
			findClose.type = 'button';
			findClose.className = 'vibe-browser-find-close';
			findClose.textContent = '×';
			findClose.title = 'Close find bar (Esc)';
			const findInput = document.createElement('input');
			findInput.type = 'text';
			findInput.className = 'vibe-browser-find-input';
			findInput.placeholder = 'Find in page';
			findInput.setAttribute('aria-label', 'Find in page');
			const findPrev = document.createElement('button');
			findPrev.type = 'button';
			findPrev.className = 'vibe-browser-find-btn';
			findPrev.textContent = 'Prev';
			const findNext = document.createElement('button');
			findNext.type = 'button';
			findNext.className = 'vibe-browser-find-btn';
			findNext.textContent = 'Next';
			const findStatus = document.createElement('span');
			findStatus.className = 'vibe-browser-find-status';
			findBar.append(findClose, findInput, findPrev, findNext, findStatus);

			const toolbarPopover = document.createElement('div');
			toolbarPopover.className = 'vibe-browser-popover';
			toolbarPopover.setAttribute('role', 'dialog');
			toolbarPopover.hidden = true;

			root.append(menuBar, tabStrip, toolbar, bookmarksBar, display, findBar);
			const tabMenu = document.createElement('div');
			tabMenu.className = 'vibe-browser-tab-menu vgtk-theme';
			tabMenu.setAttribute('role', 'menu');
			tabMenu.setAttribute('aria-label', 'Tab options');
			tabMenu.hidden = true;
			root.append(tabMenu, bookmarkMenu, menuBarDropdown, toolbarPopover);
			win.content.appendChild(root);

			const chromeTabs = new VibeChromeTabs();
			chromeTabs.init(tabList);
			const layoutObserver = new ResizeObserver(() => {
				chromeTabs.cancelDrag();
				chromeTabs.layoutTabs();
			});
			layoutObserver.observe(tabList);
			const tabs: BrowserTab[] = [];
			let active: BrowserTab | null = null;
			let closed = false;
			// the window lets its host tabs go back to the host (release), or the host closed them
			let releasing = false;
			const hostTabGone = new Set<BrowserTab>();
			let bookmarks = loadBrowserBookmarks();
			let readingList = loadReadingList();
			const visitHistory: HistoryEntry[] = [];
			type DownloadEntry = {
				name: string;
				url: string;
				sourceUrl: string;
				size: number;
				time: number;
				isBlob: boolean;
			};
			const downloadsList: DownloadEntry[] = [];
			const MAX_DOWNLOADS = 50;
			const formatDownloadSize = (bytes: number): string => {
				if (!bytes || bytes < 0) return 'Unknown size';
				if (bytes < 1024) return `${bytes} B`;
				if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
				return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
			};
			const triggerBlobOrUrlDownload = (entry: DownloadEntry): void => {
				const link = document.createElement('a');
				link.href = entry.url;
				link.download = entry.name;
				if (!entry.isBlob) {
					link.target = '_blank';
					link.rel = 'noopener noreferrer';
				}
				link.click();
			};
			const recordDownload = (name: string, sourceUrl: string, size: number, blob?: Blob): DownloadEntry => {
				const isBlob = Boolean(blob);
				const url = blob ? URL.createObjectURL(blob) : sourceUrl;
				const entry: DownloadEntry = {
					name,
					url,
					sourceUrl,
					size: blob ? blob.size : size,
					time: Date.now(),
					isBlob,
				};
				downloadsList.unshift(entry);
				while (downloadsList.length > MAX_DOWNLOADS) {
					const evicted = downloadsList.pop();
					if (evicted?.isBlob) URL.revokeObjectURL(evicted.url);
				}
				return entry;
			};
			const clearDownloadsList = (): void => {
				for (const dl of downloadsList) {
					if (dl.isBlob) URL.revokeObjectURL(dl.url);
				}
				downloadsList.length = 0;
			};
			let lastEditableTarget: HTMLElement | null = null;
			const rememberEditableTarget = (target: EventTarget | null): void => {
				if (!target || typeof target !== 'object') return;
				const el = target as HTMLElement;
				const tag = el.tagName?.toUpperCase();
				if (tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable) {
					lastEditableTarget = el;
				}
			};
			const onWindowFocusIn = (event: FocusEvent): void => {
				rememberEditableTarget(event.target);
			};
			document.addEventListener('focusin', onWindowFocusIn, true);
			const performClipboardAction = async (action: 'cut' | 'copy' | 'paste'): Promise<void> => {
				const isTextControl = (el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement => {
					if (!el || typeof el !== 'object') return false;
					const tag = (el as HTMLElement).tagName?.toUpperCase();
					return tag === 'INPUT' || tag === 'TEXTAREA';
				};
				let innerDoc: Document | null = null;
				try {
					innerDoc = active?.iframe.contentDocument ?? null;
				} catch {
					innerDoc = null;
				}
				const candidates: Array<Element | null | undefined> = [
					document.activeElement,
					innerDoc?.activeElement,
					lastEditableTarget && lastEditableTarget.isConnected ? lastEditableTarget : null,
				];
				const control = candidates.find((el) => isTextControl(el ?? null)) as HTMLInputElement | HTMLTextAreaElement | undefined;
				try {
					if (control) {
						const start = control.selectionStart ?? control.value.length;
						const end = control.selectionEnd ?? control.value.length;
						if (action === 'copy') {
							const selected = control.value.slice(start, end);
							if (selected && navigator.clipboard?.writeText) {
								await navigator.clipboard.writeText(selected);
							}
						} else if (action === 'cut') {
							const selected = control.value.slice(start, end);
							if (selected && navigator.clipboard?.writeText) {
								await navigator.clipboard.writeText(selected);
							}
							if (!control.readOnly && !control.disabled && start !== end) {
								control.setRangeText('', start, end, 'start');
								control.dispatchEvent(new Event('input', { bubbles: true }));
							}
						} else if (action === 'paste') {
							if (!control.readOnly && !control.disabled && navigator.clipboard?.readText) {
								const text = await navigator.clipboard.readText();
								control.setRangeText(text, start, end, 'end');
								control.dispatchEvent(new Event('input', { bubbles: true }));
							}
						}
						control.focus();
						return;
					}
					const targetDoc =
						innerDoc && (innerDoc.getSelection()?.toString() || (innerDoc.activeElement as HTMLElement | null)?.isContentEditable)
							? innerDoc
							: document;
					const sel = targetDoc.getSelection();
					if (action === 'copy') {
						const text = sel?.toString() ?? '';
						if (text && navigator.clipboard?.writeText) {
							await navigator.clipboard.writeText(text);
						}
					} else if (action === 'cut') {
						const text = sel?.toString() ?? '';
						if (text && navigator.clipboard?.writeText) {
							await navigator.clipboard.writeText(text);
						}
						const activeEl = targetDoc.activeElement as HTMLElement | null;
						if (activeEl?.isContentEditable && sel && sel.rangeCount > 0) {
							sel.deleteFromDocument();
						}
					} else if (action === 'paste') {
						const activeEl = targetDoc.activeElement as HTMLElement | null;
						if (activeEl?.isContentEditable && sel && sel.rangeCount > 0 && navigator.clipboard?.readText) {
							const text = await navigator.clipboard.readText();
							const range = sel.getRangeAt(0);
							range.deleteContents();
							const node = targetDoc.createTextNode(text);
							range.insertNode(node);
							range.setStartAfter(node);
							range.collapse(true);
							sel.removeAllRanges();
							sel.addRange(range);
						}
					}
				} catch (error) {
					console.warn(`Clipboard ${action} failed:`, error);
				}
			};
			const MAX_CLOSED_TABS = 25;
			const closedTabs: Array<{url: string | null; title: string; icon: string}> = [];
			let menubarPinned = false;
			let menubarTempVisible = false;
			let activeMenubarId: string | null = null;
			let activePopoverKind: string | null = null;
			let altSoloPending = false;
			const syncMenubarVisibility = () => {
				menuBar.hidden = !(menubarPinned || menubarTempVisible);
				if (menuBar.hidden) {
					menuBarDropdown.hidden = true;
					activeMenubarId = null;
					for (const item of menuBarItems) {
						item.button.classList.remove('is-open');
						item.button.setAttribute('aria-expanded', 'false');
					}
				}
			};
			const dismissMenubarDropdown = (hideTempBar = false) => {
				menuBarDropdown.hidden = true;
				menuBarDropdown.replaceChildren();
				activeMenubarId = null;
				for (const item of menuBarItems) {
					item.button.classList.remove('is-open');
					item.button.setAttribute('aria-expanded', 'false');
				}
				if (hideTempBar && !menubarPinned) {
					menubarTempVisible = false;
					syncMenubarVisibility();
				}
			};
			const dismissToolbarPopover = () => {
				if (toolbarPopover.hidden) return;
				toolbarPopover.hidden = true;
				toolbarPopover.replaceChildren();
				activePopoverKind = null;
				bookmarksBtn.setAttribute('aria-expanded', 'false');
				bookmarksBtn.classList.remove('is-open');
				downloadsBtn.classList.remove('is-open');
				pocketBtn.classList.remove('is-open');
			};
			const dismissBookmarkMenu = () => {
				if(bookmarkMenu.hidden)return;
				bookmarkMenu.hidden = true;
				bookmarkMenu.replaceChildren();
				bookmarkOverflow.setAttribute('aria-expanded', 'false');
				bookmarkOverflow.classList.remove('vibe-browser-bookmarks-overflow-open');
			};
			const dismissTabMenu = () => {
				tabMenu.hidden = true;
				dismissBookmarkMenu();
				dismissInstallPopover();
				dismissToolbarPopover();
				dismissMenubarDropdown(false);
			};
			let draggedBookmark: string | null = null;
			const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
			const syncTabOrder = () => {
				const positions = chromeTabs.tabEls;
				tabs.sort((a, b) => positions.indexOf(a.button) - positions.indexOf(b.button));
			};
			const setTabPinned = (tab: BrowserTab, pinned: boolean) => {
				if (closed || tab.closed || tab.pinned === pinned) return;
				tab.pinned = pinned;
				chromeTabs.setTabPinned(tab.button, pinned);
				syncTabOrder();
			};
			const moveTab = (moving: BrowserTab, destination: number): boolean => {
				const oldIndex = tabs.indexOf(moving);
				const pinnedCount = tabs.filter((item) => !item.closed && item.pinned).length;
				const minIndex = moving.pinned ? 0 : pinnedCount;
				const maxIndex = moving.pinned ? Math.max(0, pinnedCount - 1) : tabs.length - 1;
				const targetIndex = Math.max(minIndex, Math.min(maxIndex, destination));
				if(oldIndex < 0 || targetIndex === oldIndex || moving.closed)return false;
				chromeTabs.animateTabMove(moving.button, oldIndex, targetIndex);
				return true;
			};
			const reopenClosedTab = () => {
				const last = closedTabs.shift();
				if (!last) return;
				const restored = createTab(last.url || undefined, true);
				if (restored && !last.url && last.title) {
					restored.title = last.title;
					updateTab(restored);
				}
			};
			tabList.addEventListener('tabReorder', syncTabOrder);
			tabList.addEventListener('tabStripDblClick', () => createTab());
			// Prevent the titlebar double-click maximize handler from firing when double-clicking
			// empty space in the tab strip to open a new tab; single-click drag still moves the window.
			let lastEmptyStripPress = { time: -Infinity, x: 0, y: 0 };
			tabArea.addEventListener('pointerdown', (event) => {
				if (event.button !== 0 || !(event.target instanceof Element)) return;
				if (event.target.closest('.chrome-tab, button, a, input, .vo-window-controls')) {
					lastEmptyStripPress = { time: -Infinity, x: 0, y: 0 };
					return;
				}
				const near = Math.hypot(event.clientX - lastEmptyStripPress.x, event.clientY - lastEmptyStripPress.y) <= 6;
				if (event.timeStamp - lastEmptyStripPress.time <= 400 && near) {
					lastEmptyStripPress = { time: -Infinity, x: 0, y: 0 };
					event.stopPropagation();
				} else {
					lastEmptyStripPress = { time: event.timeStamp, x: event.clientX, y: event.clientY };
				}
			});
			tabStrip.addEventListener('dblclick', (event) => {
				if (event.button !== 0 || !(event.target instanceof Element)) return;
				if (event.target.closest('.chrome-tab, button, a, input, .vo-window-controls')) return;
				event.preventDefault();
				event.stopPropagation();
				createTab();
			});
			const openGesture = (event: MouseEvent, destination: string): boolean => {
				if(event.button !== 1 && !event.ctrlKey && !event.metaKey && !event.shiftKey)return false;
				const url = resolveAddress(destination);
				if(!url)return false;
				event.preventDefault();
				event.stopPropagation();
				if(event.shiftKey && !event.ctrlKey && !event.metaKey){
					api.openBrowser(url);
				}else{
					const foreground = event.shiftKey && (event.ctrlKey || event.metaKey);
					createTab(url, foreground);
				}
				return true;
			};
			const bindDestination = (node: HTMLElement, destination: string, onNormal: () => void): void => {
				node.addEventListener('click', (event) => {
					if(!openGesture(event, destination))onNormal();
				});
				node.addEventListener('auxclick', (event) => {
					if(event.button === 1)openGesture(event, destination);
				});
				node.addEventListener('mousedown', (event) => {
					if(event.button === 1)event.preventDefault();
				});
			};

			const makeEntry = (title: string, icon: string, action: () => void, link?: string): HTMLButtonElement => {
				const button = document.createElement('button');
				button.type = 'button';
				const image = document.createElement('img');
				image.alt = '';
				image.src = icon;
				image.draggable = false;
				image.onerror = () => { image.onerror = null; image.src = browserFallbackIcon(); };
				const caption = document.createElement('span');
				caption.textContent = title;
				button.append(image, caption);
				if(link)bindDestination(button, link, action);
				else button.addEventListener('click', action);
				return button;
			};
			const launchSiteWindow = (site: InstalledSite): void => {
				if (!openVibeosApp(siteAppId(site))) {
					const target = site.startUrl || site.url;
					api.openWebApp(site.title, target, siteIcon(site.icon, target), 850, 600);
				}
			};
			let installPopoverUrl: string | null = null;
			let installPopoverRequest = 0;
			const dismissInstallPopover = (restoreFocus = false) => {
				if (installPopover.hidden) return;
				installPopover.hidden = true;
				installPopoverUrl = null;
				installPopoverRequest++;
				installError.hidden = true;
				installError.textContent = '';
				installConfirm.disabled = false;
				installConfirm.textContent = 'Install';
				installAppBtn.setAttribute('aria-expanded', 'false');
				if (restoreFocus && !installAppBtn.hidden) installAppBtn.focus();
			};
			const renderInstalledMenu = () => {
				if (browserHost) return;
				const entries = installedSites();
				installedList.replaceChildren();
				if (!entries.length) {
					const empty = document.createElement('div');
					empty.className = 'vibe-browser-installed-empty';
					empty.textContent = 'No apps installed';
					installedList.append(empty);
					return;
				}
				for (const entry of entries) {
					const row = document.createElement('div');
					row.className = 'vibe-browser-installed-row';
					const openBtn = document.createElement('button');
					openBtn.type = 'button';
					openBtn.className = 'vibe-browser-installed-open';
					openBtn.setAttribute('role', 'menuitem');
					openBtn.title = entry.url;
					const icon = document.createElement('img');
					icon.width = 16;
					icon.height = 16;
					icon.alt = '';
					icon.draggable = false;
					icon.src = siteIcon(entry.icon, entry.startUrl || entry.url);
					icon.onerror = () => {
						icon.onerror = null;
						icon.src = browserFallbackIcon();
					};
					const label = document.createElement('span');
					label.className = 'vibe-browser-installed-name';
					label.textContent = entry.title;
					openBtn.append(icon, label);
					openBtn.addEventListener('click', () => {
						updateMenu(false);
						launchSiteWindow(entry);
					});
					const removeBtn = document.createElement('button');
					removeBtn.type = 'button';
					removeBtn.className = 'vibe-browser-installed-remove';
					removeBtn.textContent = '×';
					removeBtn.title = `Uninstall ${entry.title}`;
					removeBtn.setAttribute('aria-label', `Uninstall ${entry.title}`);
					removeBtn.addEventListener('click', (event) => {
						event.stopPropagation();
						uninstallSite(entry.id);
						invalidateInstalledCache();
						renderInstalledMenu();
						updateActive();
					});
					row.append(openBtn, removeBtn);
					installedList.append(row);
				}
			};
			const updateMenu = (open: boolean) => {
				if (open) dismissInstallPopover();
				menu.hidden = !open;
				menuToggle.setAttribute('aria-expanded', String(open));
				if (open) {
					renderInstalledMenu();
					menuStatus.hidden = true;
					menuStatus.textContent = '';
					menu.style.maxHeight = '';
					const bounds = root.getBoundingClientRect();
					const toggleRect = menuToggle.getBoundingClientRect();
					const menuRect = menu.getBoundingClientRect();
					const availHeight = Math.floor(bounds.height - (toggleRect.bottom - bounds.top) - 12);
					if (menuRect.height > availHeight) {
						menu.style.maxHeight = `${Math.max(200, availHeight)}px`;
					}
				}
			};
			const tabUrl = (tab: BrowserTab): string | null => tab.host ? tab.host.url() || null : !tab.errorPage.hidden || tab.button.classList.contains('is-loading') ? tab.url : tab.frame?.url || tab.url;
			const activeUrl = (): string | null => active ? tabUrl(active) : null;
			const bookmarkEntries = (): HTMLButtonElement[] => [...bookmarkItems.querySelectorAll<HTMLButtonElement>(':scope > .vibe-browser-bookmark')];
			// Show every entry that fits whole; once one does not, the chevron
			// takes its room and that entry and every later one move to its menu.
			const layoutBookmarks = () => {
				dismissBookmarkMenu();
				const entries = bookmarkEntries();
				for(const entry of entries)entry.hidden = false;
				bookmarkOverflow.hidden = true;
				if(bookmarksBar.hidden || !entries.length)return;
				const fits = (limit: number) => (entry: HTMLElement) => entry.getBoundingClientRect().right <= limit + 0.5;
				if(entries.every(fits(bookmarkItems.getBoundingClientRect().right)))return;
				bookmarkOverflow.hidden = false;
				const limit = bookmarkItems.getBoundingClientRect().right;
				const first = entries.findIndex(entry => !fits(limit)(entry));
				for(const entry of entries.slice(first < 0 ? entries.length : first))entry.hidden = true;
			};
			const openBookmarkMenu = (fromKeyboard: boolean) => {
				const overflowed = entriesHidden();
				if(!overflowed.length)return;
				dismissTabMenu();
				updateMenu(false);
				for(const bookmark of overflowed){
					const item = makeEntry(bookmark.title, bookmarkIcon(bookmark), () => {
						if(active)void navigate(active, bookmark.url);
						else createTab(bookmark.url);
					}, bookmark.url);
					item.setAttribute('role', 'menuitem');
					item.dataset.bookmarkUrl = bookmark.url;
					item.title = bookmark.description ? `${bookmark.title}\n${bookmark.description}\n${bookmark.url}` : bookmark.url;
					item.addEventListener('click', dismissBookmarkMenu);
					item.addEventListener('auxclick', (event) => { if(event.button === 1)dismissBookmarkMenu(); });
					bookmarkMenu.append(item);
				}
				bookmarkMenu.style.maxHeight = '';
				bookmarkMenu.hidden = false;
				bookmarkOverflow.setAttribute('aria-expanded', 'true');
				bookmarkOverflow.classList.add('vibe-browser-bookmarks-overflow-open');
				const bounds = root.getBoundingClientRect();
				const anchor = bookmarkOverflow.getBoundingClientRect();
				const top = anchor.bottom - bounds.top;
				const naturalRect = bookmarkMenu.getBoundingClientRect();
				const availHeight = Math.max(160, Math.floor(bounds.height - top - 8));
				if (naturalRect.height > availHeight) {
					bookmarkMenu.style.maxHeight = `${availHeight}px`;
				}
				const width = naturalRect.width;
				bookmarkMenu.style.left = `${Math.max(0, Math.min(anchor.right - bounds.left - width, bounds.width - width))}px`;
				bookmarkMenu.style.top = `${top}px`;
				if(fromKeyboard)bookmarkMenu.querySelector<HTMLButtonElement>('button')?.focus();
			};
			const entriesHidden = (): BrowserBookmark[] => bookmarkEntries()
				.filter(entry => entry.hidden)
				.map(entry => bookmarks.find(bookmark => bookmark.url === entry.dataset.bookmarkUrl))
				.filter((bookmark): bookmark is BrowserBookmark => !!bookmark);
			bookmarkOverflow.addEventListener('click', (event) => {
				if(bookmarkMenu.hidden)openBookmarkMenu(event.detail === 0);
				else dismissBookmarkMenu();
			});
			bookmarkMenu.addEventListener('keydown', (event) => {
				if(event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End')return;
				event.preventDefault();
				const items = [...bookmarkMenu.querySelectorAll<HTMLButtonElement>('button')];
				const index = items.indexOf(document.activeElement as HTMLButtonElement);
				const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
					: (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
				items[index < 0 && event.key === 'ArrowUp' ? items.length - 1 : next]?.focus();
			});
			const bookmarkLayoutObserver = new ResizeObserver(() => layoutBookmarks());
			bookmarkLayoutObserver.observe(bookmarksBar);
			void document.fonts?.ready.then(() => { if(!closed)layoutBookmarks(); });
			// Chromium draws the drop line on whichever side of the hovered
			// bookmark the pointer is nearer, and drops on that side.
			const dropsAfter = (button: HTMLElement, event: DragEvent): boolean => {
				const bounds = button.getBoundingClientRect();
				return event.clientX > bounds.left + bounds.width / 2;
			};
			const clearBookmarkDrop = () => {
				for(const marked of bookmarkItems.querySelectorAll('.vibe-browser-bookmark-over')){
					marked.classList.remove('vibe-browser-bookmark-over', 'vibe-browser-bookmark-over-before', 'vibe-browser-bookmark-over-after');
				}
			};
			const markBookmarkDrop = (button: HTMLElement, after: boolean) => {
				if(button.classList.contains(after ? 'vibe-browser-bookmark-over-after' : 'vibe-browser-bookmark-over-before'))return;
				clearBookmarkDrop();
				button.classList.add('vibe-browser-bookmark-over', after ? 'vibe-browser-bookmark-over-after' : 'vibe-browser-bookmark-over-before');
			};
			const dropBookmark = (targetUrl: string, after: boolean) => {
				clearBookmarkDrop();
				const from = bookmarks.findIndex((item) => item.url === draggedBookmark);
				draggedBookmark = null;
				if(from < 0)return;
				const [moving] = bookmarks.splice(from, 1);
				const to = bookmarks.findIndex((item) => item.url === targetUrl);
				if(to < 0){
					bookmarks.splice(from, 0, moving);
					return;
				}
				bookmarks.splice(to + (after ? 1 : 0), 0, moving);
				saveBrowserBookmarks(bookmarks);
				renderBookmarks();
			};
			const renderBookmarks = () => {
				dismissBookmarkMenu();
				bookmarkItems.replaceChildren();
				for (const bookmark of bookmarks) {
					const button = makeEntry(bookmark.title, bookmarkIcon(bookmark), () => {
						if(active)void navigate(active, bookmark.url);
						else createTab(bookmark.url);
					}, bookmark.url);
					button.title = bookmark.description ? `${bookmark.title}\n${bookmark.description}\n${bookmark.url}` : bookmark.url;
					button.classList.add('vibe-browser-bookmark');
					button.dataset.bookmarkUrl = bookmark.url;
					button.draggable = true;
					button.addEventListener('dragstart', (event) => {
						draggedBookmark = bookmark.url;
						button.classList.add('vibe-browser-dragging-bookmark');
						if(event.dataTransfer){
							event.dataTransfer.effectAllowed = 'move';
							event.dataTransfer.setData('application/x-vibeos-bookmark', bookmark.url);
							event.dataTransfer.setData('text/uri-list', bookmark.url);
						}
					});
					button.addEventListener('dragover', (event) => {
						if(!draggedBookmark || draggedBookmark === bookmark.url)return;
						event.preventDefault();
						event.stopPropagation();
						if(event.dataTransfer)event.dataTransfer.dropEffect = 'move';
						markBookmarkDrop(button, dropsAfter(button, event));
					});
					button.addEventListener('dragleave', (event) => {
						if(!(event.relatedTarget instanceof Node) || !button.contains(event.relatedTarget))clearBookmarkDrop();
					});
					button.addEventListener('drop', (event) => {
						if(!draggedBookmark || draggedBookmark === bookmark.url)return;
						event.preventDefault();
						event.stopPropagation();
						dropBookmark(bookmark.url, dropsAfter(button, event));
					});
					button.addEventListener('dragend', () => {
						draggedBookmark = null;
						button.classList.remove('vibe-browser-dragging-bookmark');
						clearBookmarkDrop();
					});
					bookmarkItems.append(button);
				}
				layoutBookmarks();
			};
			// Empty bar space past the entries drops after the last shown one,
			// which is where the indicator is drawn.
			const lastShownBookmark = (): HTMLButtonElement | undefined => bookmarkEntries().filter(entry => !entry.hidden).at(-1);
			bookmarksBar.addEventListener('dragover', (event) => {
				if(!draggedBookmark)return;
				event.preventDefault();
				if(event.dataTransfer)event.dataTransfer.dropEffect = 'move';
				const last = lastShownBookmark();
				if(last && last.dataset.bookmarkUrl !== draggedBookmark)markBookmarkDrop(last, true);
				else clearBookmarkDrop();
			});
			bookmarksBar.addEventListener('dragleave', (event) => {
				if(!(event.relatedTarget instanceof Node) || !bookmarksBar.contains(event.relatedTarget))clearBookmarkDrop();
			});
			bookmarksBar.addEventListener('drop', (event) => {
				if(!draggedBookmark)return;
				if(event.target instanceof Element && event.target.closest('.vibe-browser-bookmark'))return;
				event.preventDefault();
				const last = lastShownBookmark()?.dataset.bookmarkUrl;
				if(last && last !== draggedBookmark)dropBookmark(last, true);
				else clearBookmarkDrop();
			});
			const recordVisit = (url: string | null, title: string, icon: string) => {
				if (!url || !/^https?:\/\//i.test(url)) return;
				const existingIdx = visitHistory.findIndex((entry) => entry.url === url);
				if (existingIdx >= 0) visitHistory.splice(existingIdx, 1);
				visitHistory.unshift({ url, title: title || url, icon: icon || browserFallbackIcon(), time: Date.now() });
				if (visitHistory.length > 40) visitHistory.length = 40;
			};
			const syncIdentityBadge = (current: string | null) => {
				identityBadge.replaceChildren();
				identityBadge.classList.remove('is-brand', 'is-secure', 'is-insecure');
				if (!current) {
					identityBadge.classList.add('is-brand');
					const img = document.createElement('img');
					img.src = foxFaviconDataUrl;
					img.alt = '';
					img.width = 16;
					img.height = 16;
					const label = document.createElement('span');
					label.textContent = 'vibeBrowser';
					identityBadge.append(img, label);
					identityBadge.title = AUSTRALIS_START_TITLE;
					return;
				}
				if (/^https:\/\//i.test(current)) {
					identityBadge.classList.add('is-secure');
					identityBadge.append(createPadlockIcon());
					identityBadge.title = 'Verified connection (HTTPS)';
				} else {
					identityBadge.classList.add('is-insecure');
					identityBadge.append(createInfoIcon());
					identityBadge.title = 'Site information';
				}
			};
			const updateActive = (force = false) => {
				if (closed || !active) return;
				const current = activeUrl();
				if (force || document.activeElement !== address) address.value = current ?? '';
				syncIdentityBadge(current);
				// Navigation metadata can throw while a proxied iframe is crossing
				// origins or committing a navigation. Treat that state as unavailable.
				const host = active.host;
				let canBack = false;
				let canForward = false;
				try {
					canBack = host ? host.canGoBack() : active.runner ? active.runner.canGoBack : active.frame?.canGoBack === true;
					canForward = host ? host.canGoForward() : active.runner ? active.runner.canGoForward : active.frame?.canGoForward === true;
				} catch { /* transient frame navigation / cross-origin document */ }
				back.disabled = !canBack;
				forward.disabled = !canForward;
				forward.hidden = !canForward;
				const loading = active.button.classList.contains('is-loading');
				reload.classList.toggle('is-loading', loading);
				reload.replaceChildren(loading ? createStopIcon() : createReloadIcon());
				reload.title = loading ? 'Stop loading this page' : 'Reload current page (Ctrl+R)';
				reload.setAttribute('aria-label', loading ? 'Stop' : 'Reload');
				reload.disabled = !loading && (!current || !(active.frame || active.runner || host || !active.errorPage.hidden));
				star.disabled = !current;
				const saved = !!current && bookmarks.some(item => item.url === current);
				star.classList.toggle('is-bookmarked', saved);
				star.replaceChildren(createStarIcon(saved));
				star.title = saved ? 'Edit or remove bookmark (Ctrl+D)' : 'Bookmark this page (Ctrl+D)';
				star.setAttribute('aria-label', star.title);
				const inReadingList = !!current && readingList.some(item => item.url === current);
				pocketBtn.classList.toggle('is-saved', inReadingList);
				pocketBtn.title = inReadingList ? 'Saved in Reading List' : 'Save to Reading List';
				installStomp.disabled = !current;
				installPwa.disabled = !current;
				external.disabled = !current;
				const httpSite = !browserHost && !!current && /^https?:\/\//i.test(current) && active.errorPage.hidden;
				if (!httpSite) {
					installAppBtn.hidden = true;
					installAppBtn.classList.remove('is-installed');
					delete installAppBtn.dataset.installedId;
					installPwa.textContent = 'Install PWA';
					dismissInstallPopover();
				} else {
					const installed = findInstalledForUrl(current);
					installAppBtn.hidden = false;
					if (installed) {
						if (installAppBtn.dataset.installedId !== installed.id) {
							installAppBtn.replaceChildren(createOpenAppIcon());
							installAppBtn.dataset.installedId = installed.id;
						}
						installAppBtn.classList.add('is-installed');
						const label = `Open ${installed.title} app`;
						installAppBtn.title = label;
						installAppBtn.setAttribute('aria-label', label);
						installAppBtn.setAttribute('aria-haspopup', 'false');
						installPwa.textContent = label;
						dismissInstallPopover();
					} else {
						if (installAppBtn.dataset.installedId) {
							installAppBtn.replaceChildren(createInstallAppIcon());
							delete installAppBtn.dataset.installedId;
						}
						installAppBtn.classList.remove('is-installed');
						let fallbackTitle = active.title;
						if (!fallbackTitle || fallbackTitle === AUSTRALIS_START_TITLE) {
							try { fallbackTitle = new URL(current).hostname.replace(/^www\./i, ''); } catch { fallbackTitle = current; }
						}
						const label = `Install ${fallbackTitle} as app`;
						installAppBtn.title = label;
						installAppBtn.setAttribute('aria-label', label);
						installAppBtn.setAttribute('aria-haspopup', 'dialog');
						installPwa.textContent = 'Install PWA';
					}
				}
				win.setTitle(active.title === AUSTRALIS_START_TITLE ? 'vibeBrowser' : `${active.title} - vibeBrowser`);
			};
			const updateTab = (tab: BrowserTab) => {
				chromeTabs.updateTab(tab.button, {title: tab.title, favicon: tab.favicon});
				tab.button.title = tab.title;
				if (tab === active) updateActive();
			};
			const refreshMetadata = (tab: BrowserTab) => {
				// a host's tab has its title and icon from the host
				if (tab.host || browserHost) return;
				const current = tab.frame?.url || tab.url;
				if (!current || tab.closed || current === tab.lastMetadataUrl) return;
				if (tab.metadataTimer) window.clearTimeout(tab.metadataTimer);
				tab.metadataTimer = window.setTimeout(() => {
					tab.metadataTimer = 0;
					if (closed || tab.closed) return;
					const targetUrl = tab.frame?.url || tab.url;
					if (!targetUrl || targetUrl === tab.lastMetadataUrl) return;
					tab.lastMetadataUrl = targetUrl;
					const request = ++tab.metadataRequest;
					const document = tabDocument(tab);
					void (async () => {
						try {
							const info = await inspectSite(targetUrl, document);
							if (closed || tab.closed || request !== tab.metadataRequest || (tab.frame?.url || tab.url) !== targetUrl) return;
							const metadata = info as unknown as Record<string, unknown>;
							if (typeof metadata.title === 'string' && metadata.title.trim()) tab.title = metadata.title.trim().slice(0, 160);
							tab.favicon = siteIcon(metadata.icon ?? metadata.favicon, targetUrl);
							updateTab(tab);
						} catch {
							// A failed metadata fetch must not interrupt navigation.
						}
					})();
				}, 180);
			};
			const clearError = (tab: BrowserTab) => {
				tab.errorPage.hidden = true;
				tab.errorPage.replaceChildren();
			};
			const showError = (tab: BrowserTab, target: string | null, error: unknown) => {
				tab.metadataRequest++;
				tab.url = target;
				tab.title = target ? new URL(target).hostname : 'New Tab';
				tab.iframe.hidden = true;
				tab.home.hidden = true;
				const page = browserErrorPage(target, String(error instanceof Error ? error.message : error));
				tab.errorPage.replaceWith(page);
				tab.errorPage = page;
				updateTab(tab);
				if (tab === active) updateActive(true);
			};
			const syncFrame = (tab: BrowserTab, inspect = false) => {
				if (closed || tab.closed || !tab.errorPage.hidden) return;
				if (tab.host) {
					const current = tab.host.url();
					if (current) {
						tab.url = current;
						tab.home.hidden = true;
						tab.iframe.hidden = false;
					}
					tab.title = (tab.host.title() || current || 'New Tab').slice(0, 160);
					const icon = tab.host.icon();
					tab.favicon = icon && /^(?:data|blob):/i.test(icon) ? icon : browserFallbackIcon();
					tab.button.classList.toggle('is-loading', tab.host.loading());
					updateTab(tab);
					return;
				}
				if (!tab.frame) return;
				const current = tab.frame.url;
				if (current && tryForwardCustomSchemeNavigation(api, current)) return;
				if (current) {
					if (current !== tab.url) tab.metadataRequest++;
					tab.url = current;
					tab.home.hidden = true;
					tab.iframe.hidden = false;
				}
				if (tab.frame.title) tab.title = tab.frame.title.slice(0, 160);
				if (current) recordVisit(current, tab.title, tab.favicon);
				updateTab(tab);
				if (inspect) void refreshMetadata(tab);
			};
			const onFrameLinkGesture = (event: MouseEvent): void => {
				const document = event.currentTarget;
				const tab = tabs.find((item) => item.innerDocument === document);
				const target = event.target as Element | null;
				if(!tab || tab.closed || !target || typeof target.closest !== 'function')return;
				const anchor = target.closest('a[href], area[href]');
				if(!anchor || anchor.hasAttribute('download'))return;
				const raw = anchor.getAttribute('href');
				if(!raw || raw.startsWith('#'))return;
				try {
					const base = tab.frame?.url || tab.url || tab.iframe.contentDocument?.baseURI || location.href;
					const destination = new URL(raw, base);
					if (tryForwardCustomSchemeNavigation(api, destination.href)) {
						event.preventDefault();
						event.stopImmediatePropagation();
						return;
					}
					if(event.button !== 1 && !event.ctrlKey && !event.metaKey && !event.shiftKey)return;
					if(!['http:', 'https:'].includes(destination.protocol))return;
					if(openGesture(event, destination.href))event.stopImmediatePropagation();
				}catch {
					// Invalid links retain the proxied page's default behavior.
				}
			};
			const onFrameDownloadClick = (event: MouseEvent): void => {
				if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
				const doc = event.currentTarget;
				const tab = tabs.find((item) => item.innerDocument === doc);
				const target = event.target as Element | null;
				if (!tab || tab.closed || !target || typeof target.closest !== 'function') return;
				const anchor = target.closest('a[download][href]');
				if (!anchor) return;
				const raw = anchor.getAttribute('href');
				if (!raw || raw.startsWith('#')) return;
				try {
					const base = tab.frame?.url || tab.url || tab.iframe.contentDocument?.baseURI || location.href;
					const dest = new URL(raw, base);
					if (tryForwardCustomSchemeNavigation(api, dest.href)) {
						event.preventDefault();
						event.stopPropagation();
						return;
					}
					if (!['http:', 'https:', 'blob:', 'data:'].includes(dest.protocol)) return;
					const attrName = anchor.getAttribute('download')?.trim() || '';
					const pathName = dest.pathname.split('/').filter(Boolean).pop() || 'download';
					const fileName = (attrName || pathName).replace(/[\\/:*?"<>|]+/g, '-') || 'download';
					if (dest.protocol === 'http:' || dest.protocol === 'https:') {
						event.preventDefault();
						event.stopPropagation();
						void (async () => {
							try {
								const res = await stompFetch(dest.href);
								if (res.ok) {
									const blob = await res.blob();
									const entry = recordDownload(fileName, dest.href, blob.size, blob);
									triggerBlobOrUrlDownload(entry);
									return;
								}
							} catch {
								// Fall through to URL entry when fetch is blocked.
							}
							const entry = recordDownload(fileName, dest.href, 0);
							triggerBlobOrUrlDownload(entry);
						})();
					} else {
						recordDownload(fileName, dest.href, 0);
					}
				} catch {
					// Ignore invalid download URLs.
				}
			};
			const onFrameMiddleDown = (event: MouseEvent): void => {
				const target = event.target as Element | null;
				if(event.button === 1 && target && typeof target.closest === 'function' && target.closest('a[href], area[href]')){
					event.preventDefault();
				}
			};
			const attachDocument = (tab: BrowserTab) => {
				if (tab.innerDocument) {
					try {
						tab.innerDocument.removeEventListener('keydown', onShortcut, true);
						tab.innerDocument.removeEventListener('focusin', onWindowFocusIn, true);
						tab.innerDocument.removeEventListener('pointerdown', onFramePointer, true);
						tab.innerDocument.removeEventListener('click', onFrameLinkGesture, true);
						tab.innerDocument.removeEventListener('click', onFrameDownloadClick, true);
						tab.innerDocument.removeEventListener('auxclick', onFrameLinkGesture, true);
						tab.innerDocument.removeEventListener('mousedown', onFrameMiddleDown, true);
					} catch {
						// The frame may have navigated away since the last load.
					}
					tab.innerDocument = null;
				}
				const doc = tabDocument(tab);
				if (!doc) return;
				tab.innerDocument = doc;
				try {
					if (doc.defaultView) installPortalFileInputHooks(doc.defaultView);
				} catch {
					// Ignore restricted view.
				}
				doc.addEventListener('keydown', onShortcut, true);
				doc.addEventListener('focusin', onWindowFocusIn, true);
				doc.addEventListener('pointerdown', onFramePointer, true);
				doc.addEventListener('click', onFrameLinkGesture, true);
				doc.addEventListener('click', onFrameDownloadClick, true);
				doc.addEventListener('auxclick', onFrameLinkGesture, true);
				doc.addEventListener('mousedown', onFrameMiddleDown, true);
			};
			const bindFrame = (tab: BrowserTab, frame: StompFrame, controller: StompControllerInstance) => {
				tab.frame = frame;
				tab.owner = controller;
				frameOpeners.set(frame, target => createTab(target));
				tab.frameNavigate = () => {
					if (tab.errorPage.hidden && !tab.button.classList.contains('is-loading')) syncFrame(tab, true);
				};
				frame.addEventListener('navigate', tab.frameNavigate);
				tab.frameLoad = () => {
					attachDocument(tab);
					if (tab.errorPage.hidden && !tab.button.classList.contains('is-loading')) syncFrame(tab, true);
				};
				tab.iframe.addEventListener('load', tab.frameLoad);
				if (tab === active) updateActive();
			};
			const connect = (tab: BrowserTab): Promise<StompFrame | null> => {
				if (browserHost) return Promise.resolve(null);
				if (tab.frame) return Promise.resolve(tab.frame);
				if (tab.connection) return tab.connection;
				tab.connection = (async () => {
					const controller = await getController();
					if (closed || tab.closed) return null;
					if (tab.frame) return tab.frame;
					const frame = controller.createFrame(tab.iframe);
					bindFrame(tab, frame, controller);
					return frame;
				})().catch((error: unknown) => {
					tab.connection = null;
					throw error;
				});
				return tab.connection;
			};
			// the host's tab shows in this tab's panel: its live element moves in, or lies over it
			const bindHost = (tab: BrowserTab, host: HostTab) => {
				const placeholder = tab.iframe;
				tab.host = host;
				let element = host.element;
				let unlay: (() => void) | null = null;
				const show = () => {
					element = host.element;
					if(element !== tab.iframe){
						if(tab.iframe === placeholder)placeholder.remove();
						tab.iframe = element;
					}
					element.classList.add('vibe-browser-frame');
					element.hidden = false;
					if(!placeFrame(tab.panel, element) && !unlay)unlay = overlayFrame(tab.panel, () => tab.iframe, win.element);
				};
				const onFocus = () => {
					win.focus();
					if(active !== tab)switchTab(tab);
				};
				show();
				element.addEventListener('focus', onFocus);
				const unwatch = host.watch(() => {
					if(tab.closed)return;
					if(host.closed()){
						closeTab(tab, false, false, true);
						return;
					}
					if(host.element !== element){
						element.removeEventListener('focus', onFocus);
						show();
						element.addEventListener('focus', onFocus);
					}
					syncFrame(tab);
				});
				tab.unbindHost = () => {
					unwatch();
					element.removeEventListener('focus', onFocus);
					unlay?.();
					element.classList.remove('vibe-browser-frame');
					element.hidden = false;
					tab.unbindHost = null;
				};
				syncFrame(tab);
			};
			const clearRunnerTimer = (tab: BrowserTab) => {
				if (tab.runner?.readyTimer) {
					window.clearTimeout(tab.runner.readyTimer);
					tab.runner.readyTimer = 0;
				}
			};
			const ensureRunner = (tab: BrowserTab, target: string) => {
				if (tab.runner) {
					if (tab.runner.ready) {
						if (!tab.runner.initialized) {
							tab.runner.initialized = true;
							tab.runner.pendingUrl = null;
							tab.runner.post({ type: 'init', relay: getRelayUrl(), url: target });
						} else {
							tab.runner.post({ type: 'navigate', url: target });
						}
					} else {
						tab.runner.pendingUrl = target;
					}
					return;
				}
				const runner: RunnerTabState = {
					ready: false,
					initialized: false,
					canGoBack: false,
					canGoForward: false,
					loading: true,
					pendingUrl: target,
					readyTimer: 0,
					queue: [],
					post: (message) => {
						if (!runner.ready) {
							runner.queue.push(message);
							return;
						}
						try {
							tab.iframe.contentWindow?.postMessage({ channel: sandboxRunnerChannel, ...message }, sandboxRunnerOrigin);
						} catch {
							// Cross-origin runner frame may have been unloaded.
						}
					},
				};
				tab.runner = runner;
				runner.readyTimer = window.setTimeout(() => {
					runner.readyTimer = 0;
					if (closed || tab.closed || tab.runner !== runner || runner.ready) return;
					tab.runner = null;
					tab.button.classList.remove('is-loading');
					showError(tab, runner.pendingUrl || tab.url, new Error('Sandbox proxy runner did not respond'));
				}, 15000);
				tab.iframe.src = sandboxRunnerUrl;
			};
			const onRunnerMessage = (event: MessageEvent) => {
				if (closed || event.origin !== sandboxRunnerOrigin) return;
				const data = event.data as Record<string, unknown> | null;
				if (!data || typeof data !== 'object' || data.channel !== sandboxRunnerChannel || typeof data.type !== 'string') return;
				const tab = tabs.find((item) => !item.closed && item.runner && item.iframe.contentWindow === event.source);
				if (!tab || !tab.runner) return;
				const runner = tab.runner;
				switch (data.type) {
					case 'ready': {
						clearRunnerTimer(tab);
						runner.ready = true;
						if (!runner.initialized) {
							runner.initialized = true;
							const initialUrl = runner.pendingUrl;
							runner.pendingUrl = null;
							runner.post({ type: 'init', relay: getRelayUrl(), url: initialUrl ?? undefined });
						}
						while (runner.queue.length) {
							const next = runner.queue.shift();
							if (next) runner.post(next);
						}
						if (pageZoom !== 1) runner.post({ type: 'zoom', zoom: pageZoom });
						break;
					}
					case 'state': {
						runner.canGoBack = data.canGoBack === true;
						runner.canGoForward = data.canGoForward === true;
						runner.loading = data.loading === true;
						tab.button.classList.toggle('is-loading', runner.loading);
						if (typeof data.url === 'string' && data.url) {
							if (data.url !== tab.url) tab.metadataRequest++;
							tab.url = data.url;
							clearError(tab);
							tab.home.hidden = true;
							tab.iframe.hidden = false;
						}
						if (typeof data.title === 'string' && data.title.trim()) {
							tab.title = data.title.trim().slice(0, 160);
						}
						if (typeof data.favicon === 'string' && data.favicon.trim()) {
							tab.favicon = siteIcon(data.favicon, tab.url || '');
						}
						updateTab(tab);
						if (tab === active) updateActive();
						break;
					}
					case 'error': {
						runner.loading = false;
						tab.button.classList.remove('is-loading');
						const failedUrl = typeof data.url === 'string' && data.url ? data.url : tab.url;
						const message = typeof data.message === 'string' && data.message ? data.message : 'Could not load page';
						showError(tab, failedUrl, new Error(message));
						break;
					}
					case 'openTab':
					case 'openPopup':
					case 'popup': {
						if (typeof data.url === 'string' && data.url) {
							const features = typeof data.features === 'string' ? data.features : '';
							const wMatch = /\bwidth\s*=\s*(\d+)/i.exec(features);
							const hMatch = /\bheight\s*=\s*(\d+)/i.exec(features);
							const isPopup = data.type !== 'openTab' || (!!wMatch && !!hMatch);
							if (isPopup && api.openWebApp) {
								const pw = Math.max(360, Math.min(1440, wMatch ? Number(wMatch[1]) : 920));
								const ph = Math.max(280, Math.min(900, hMatch ? Number(hMatch[1]) : 640));
								api.openWebApp(data.url, typeof data.title === 'string' && data.title ? data.title : new URL(data.url).hostname, undefined, pw, ph);
							} else {
								createTab(data.url, data.foreground !== false);
							}
						}
						break;
					}
					case 'focus': {
						win.focus();
						break;
					}
				}
			};
			const navigate = async (tab: BrowserTab, target: string) => {
				if (closed || tab.closed) return;
				if (tryForwardCustomSchemeNavigation(api, target)) return;
				dismissTabMenu();
				if (browserHost) {
					tab.home.hidden = true;
					tab.iframe.hidden = false;
					if (tab.host) tab.host.navigate(target);
					else bindHost(tab, browserHost.createTab(target));
					if (tab === active) {
						browserHost.activate(tab.host as HostTab);
						updateActive(true);
					}
					return;
				}
				const request = ++tab.request;
				tab.button.classList.add('is-loading');
				tab.metadataRequest++;
				tab.lastMetadataUrl = null;
				tab.url = target;
				tab.title = new URL(target).hostname || target;
				tab.favicon = browserFallbackIcon();
				tab.home.hidden = true;
				tab.iframe.hidden = !tab.errorPage.hidden;
				clearError(tab);
				updateTab(tab);
				if (tab === active) updateActive(true);
				if (useCrossOriginRunner() && /^https?:\/\//i.test(target)) {
					tab.iframe.hidden = false;
					ensureRunner(tab, target);
					return;
				}
				try {
					const frame = await connect(tab);
					if (!frame || closed || tab.closed || request !== tab.request) return;
					await frame.go(target);
					if (closed || tab.closed || request !== tab.request) return;
					clearError(tab);
					tab.iframe.hidden = false;
					tab.button.classList.remove('is-loading');
					syncFrame(tab, true);
				} catch (error) {
					if (!closed && !tab.closed && request === tab.request) {
						showError(tab, target, error);
					}
				} finally {
					if(request === tab.request)tab.button.classList.remove('is-loading');
				}
			};
			const switchTab = (tab: BrowserTab, focusWindow = true) => {
				if (closed || tab.closed) return;
				dismissTabMenu();
				active = tab;
				if(chromeTabs.activeTabEl !== tab.button)chromeTabs.setCurrentTab(tab.button);
				for (const entry of tabs) {
					const selected = entry === tab;
					entry.panel.hidden = !selected;
					if (!browserHost) entry.panel.style.contentVisibility = selected ? 'visible' : 'hidden';
					entry.button.setAttribute('aria-selected', String(selected));
					entry.button.tabIndex = selected ? 0 : -1;
				}
				updateMenu(false);
				updateActive(true);
				// a window handing a tab over to another keeps its focus, and the host its active tab
				if(!focusWindow)return;
				win.focus();
				if (tab.host) browserHost?.activate(tab.host);
			};
			// Hands a tab whose iframe another window has adopted over without
			// unloading it: drop this window's listeners and model entry only.
			const releaseTab = (tab: BrowserTab) => {
				const handover = {frame: tab.frame, owner: tab.owner, runner: tab.runner};
				dismissTabMenu();
				if (tab.host) {
					// the host keeps its tab: only this window stops following it. Its element is
					// in the adopting window's panel by now (or laid over it); one still in this
					// panel goes back to the host before the panel goes
					const host = tab.host;
					tab.unbindHost?.();
					tab.host = null;
					if (tab.iframe.parentNode === tab.panel) browserHost?.returnTab(host);
				}
				const index = tabs.indexOf(tab);
				if (tab.metadataTimer) {
					window.clearTimeout(tab.metadataTimer);
					tab.metadataTimer = 0;
				}
				tab.closed = true;
				tab.request++;
				tab.metadataRequest++;
				if (tab.innerDocument) {
					try {
						tab.innerDocument.removeEventListener('keydown', onShortcut, true);
						tab.innerDocument.removeEventListener('pointerdown', onFramePointer, true);
						tab.innerDocument.removeEventListener('click', onFrameLinkGesture, true);
						tab.innerDocument.removeEventListener('auxclick', onFrameLinkGesture, true);
						tab.innerDocument.removeEventListener('mousedown', onFrameMiddleDown, true);
					} catch {
						// The frame may have already navigated.
					}
					tab.innerDocument = null;
				}
				if (tab.frame) {
					frameOpeners.delete(tab.frame);
					if (tab.frameNavigate) tab.frame.removeEventListener('navigate', tab.frameNavigate);
				}
				if (tab.frameLoad) tab.iframe.removeEventListener('load', tab.frameLoad);
				if (tab.bridgeLoad) tab.iframe.removeEventListener('load', tab.bridgeLoad);
				tab.frame = null;
				tab.owner = null;
				tab.runner = null;
				tab.frameNavigate = null;
				tab.frameLoad = null;
				tab.bridgeLoad = null;
				chromeTabs.removeTab(tab.button);
				tab.panel.remove();
				const currentIndex = tabs.indexOf(tab);
				if(currentIndex >= 0)tabs.splice(currentIndex, 1);
				syncTabOrder();
				if(!tabs.length){
					win.close();
					return handover;
				}
				if(active === tab || active?.closed) switchTab(tabs[Math.min(index, tabs.length - 1)], false);
				return handover;
			};
			// transferring: the tab lives on in another window; hostGone: the host closed its tab itself
			const closeTab = (tab: BrowserTab, alreadyRemoved = false, transferring = false, hostGone = false) => {
				if (tab.closed) return;
				dismissTabMenu();
				if (tabs.length === 1) {
					if (hostGone) hostTabGone.add(tab);
					win.close();
					return;
				}
				const lastUrl = tabUrl(tab);
				if(!transferring){
					closedTabs.unshift({url: lastUrl && /^https?:\/\//i.test(lastUrl) ? lastUrl : null, title: tab.title, icon: tab.favicon});
					closedTabs.splice(MAX_CLOSED_TABS);
				}
				const index = tabs.indexOf(tab);
				if (tab.metadataTimer) {
					window.clearTimeout(tab.metadataTimer);
					tab.metadataTimer = 0;
				}
				tab.closed = true;
				tab.request++;
				tab.metadataRequest++;
				if (tab.innerDocument) {
					try {
						tab.innerDocument.removeEventListener('keydown', onShortcut, true);
						tab.innerDocument.removeEventListener('pointerdown', onFramePointer, true);
						tab.innerDocument.removeEventListener('click', onFrameLinkGesture, true);
						tab.innerDocument.removeEventListener('auxclick', onFrameLinkGesture, true);
						tab.innerDocument.removeEventListener('mousedown', onFrameMiddleDown, true);
					} catch {
						// The frame may have already navigated.
					}
				}
				if (tab.frame) {
					frameOpeners.delete(tab.frame);
					if (tab.frameNavigate) tab.frame.removeEventListener('navigate', tab.frameNavigate);
					const ownerIndex = tab.owner?.frames.indexOf(tab.frame) ?? -1;
					if (ownerIndex !== -1) tab.owner?.frames.splice(ownerIndex, 1);
				}
				clearRunnerTimer(tab);
				tab.runner = null;
				if (tab.frameLoad) tab.iframe.removeEventListener('load', tab.frameLoad);
				if (tab.bridgeLoad) tab.iframe.removeEventListener('load', tab.bridgeLoad);
				if (tab.host) {
					// the host closes its own tab, and its element with it
					const host = tab.host;
					tab.unbindHost?.();
					if (!hostGone) host.close();
				} else tab.iframe.src = 'about:blank';
				if(!alreadyRemoved)chromeTabs.removeTab(tab.button);
				tab.panel.remove();
				// Cancelling a drag can emit tabReorder and sort the model during
				// removeTab. Never splice using the earlier, now-stale index.
				const currentIndex = tabs.indexOf(tab);
				if(currentIndex >= 0)tabs.splice(currentIndex, 1);
				syncTabOrder();
				if(active === tab || active?.closed) switchTab(tabs[Math.min(index, tabs.length - 1)]);
				for(const other of tabs)if(!other.url && !other.closed)void renderHome(other);
			};
			const openTabMenu = (tab: BrowserTab, event: MouseEvent) => {
				if(closed || tab.closed)return;
				event.preventDefault();
				event.stopPropagation();
				chromeTabs.cancelDrag();
				dismissTabMenu();
				updateMenu(false);
				syncTabOrder();
				const entry = (label: string, action: () => void, disabled = false) => {
					const button = document.createElement('button');
					button.type = 'button';
					button.setAttribute('role', 'menuitem');
					button.textContent = label;
					button.disabled = disabled;
					button.addEventListener('click', () => {
						if(tab.closed && label !== 'Reopen Closed Tab')return;
						dismissTabMenu();
						action();
					});
					return button;
				};
				const separator = document.createElement('div');
				separator.className = 'vibe-browser-tab-menu-separator';
				separator.setAttribute('role', 'separator');
				const tabIndex = tabs.indexOf(tab);
				const closableOtherTabs = tabs.filter((other) => other !== tab && !other.closed && !other.pinned);
				const closableRightTabs = tabIndex >= 0
					? tabs.slice(tabIndex + 1).filter((other) => !other.closed && !other.pinned)
					: [];
				tabMenu.replaceChildren(
					entry('New Tab', () => createTab()),
					entry('Reload', () => {
						if(tab.host)tab.host.reload();
						else if(tab.runner)tab.runner.post({ type: 'reload' });
						else if(tab.frame)void tab.frame.reload();
						else if(tab.url)void navigate(tab, tab.url);
						else void renderHome(tab);
					}),
					entry('Duplicate', () => {
						const duplicate = createTab(tabUrl(tab) || undefined, true);
						if(!duplicate)return;
						syncTabOrder();
						const from = chromeTabs.tabEls.indexOf(duplicate.button);
						const pinnedCount = tabs.filter((item) => !item.closed && item.pinned).length;
						const after = tab.pinned ? pinnedCount : Math.max(pinnedCount, tabs.indexOf(tab) + 1);
						if(from >= 0 && from !== after)chromeTabs.animateTabMove(duplicate.button, from, after);
						syncTabOrder();
					}),
					entry(tab.pinned ? 'Unpin Tab' : 'Pin Tab', () => setTabPinned(tab, !tab.pinned)),
					separator,
					entry('Close Tab', () => closeTab(tab)),
					entry('Close Other Tabs', () => {
						for(const other of closableOtherTabs)if(!other.closed)closeTab(other);
						if(!tab.closed)switchTab(tab);
					}, closableOtherTabs.length === 0),
					entry('Close Tabs to the Right', () => {
						for(const rightTab of closableRightTabs)if(!rightTab.closed)closeTab(rightTab);
					}, closableRightTabs.length === 0),
					entry('Reopen Closed Tab', () => reopenClosedTab(), closedTabs.length === 0),
				);
				tabMenu.hidden = false;
				window.dispatchEvent(new CustomEvent('vibeos:dismiss-context-menus', { detail: { source: tabMenu } }));
				const bounds = root.getBoundingClientRect();
				const menuBounds = tabMenu.getBoundingClientRect();
				const relX = event.clientX - bounds.left;
				const relY = event.clientY - bounds.top;
				const left = relX + menuBounds.width > bounds.width - 4 ? relX - menuBounds.width : relX;
				const top = relY + menuBounds.height > bounds.height - 4 ? relY - menuBounds.height : relY;
				tabMenu.style.left = `${Math.round(Math.max(4, Math.min(left, Math.max(4, bounds.width - menuBounds.width - 4))))}px`;
				tabMenu.style.top = `${Math.round(Math.max(4, Math.min(top, Math.max(4, bounds.height - menuBounds.height - 4))))}px`;
			};
			tabList.addEventListener('activeTabChange', (event: Event) => {
				const element = (event as CustomEvent<{tabEl: HTMLElement}>).detail.tabEl;
				const tab = tabs.find((entry) => entry.button === element);
				if(tab && tab !== active)switchTab(tab);
			});
			tabList.addEventListener('tabRemove', (event: Event) => {
				const element = (event as CustomEvent<{tabEl: HTMLElement}>).detail.tabEl;
				const tab = tabs.find((entry) => entry.button === element);
				if(tab && !tab.closed)closeTab(tab, true);
			});
			const goHome = (tab: BrowserTab) => {
				if (closed || tab.closed) return;
				tab.request++;
				tab.metadataRequest++;
				tab.lastMetadataUrl = null;
				tab.url = null;
				tab.title = AUSTRALIS_START_TITLE;
				tab.favicon = foxFaviconDataUrl;
				tab.button.classList.remove('is-loading');
				clearError(tab);
				tab.iframe.hidden = true;
				tab.home.hidden = false;
				void renderHome(tab);
				updateTab(tab);
				if (tab === active) updateActive(true);
			};
			const renderHome = async (tab: BrowserTab) => {
				const page = document.createElement('div');
				page.className = 'vibe-australis-start';

				const wordmark = document.createElement('div');
				wordmark.className = 'vibe-australis-wordmark';
				wordmark.textContent = 'vibeBrowser';

				const hero = document.createElement('div');
				hero.className = 'vibe-australis-hero';
				const logo = createVibeBrowserLogo();

				const searchForm = document.createElement('form');
				searchForm.className = 'vibe-australis-start-search';
				const searchIcon = document.createElement('span');
				searchIcon.className = 'vibe-australis-start-search-icon';
				searchIcon.append(createSearchGlassIcon(16));
				const startInput = document.createElement('input');
				startInput.type = 'text';
				startInput.className = 'vibe-browser-start-search-input';
				startInput.placeholder = 'Search';
				startInput.autocomplete = 'off';
				startInput.spellcheck = false;
				startInput.setAttribute('aria-label', 'Search');
				const startSubmit = document.createElement('button');
				startSubmit.type = 'submit';
				startSubmit.className = 'vibe-australis-start-submit';
				startSubmit.title = 'Search';
				startSubmit.setAttribute('aria-label', 'Search');
				startSubmit.append(createGoArrowIcon(16));
				searchForm.append(searchIcon, startInput, startSubmit);
				searchForm.addEventListener('submit', (event) => {
					event.preventDefault();
					const q = startInput.value.trim();
					if (!q) {
						startInput.focus();
						return;
					}
					const dest = resolveAddress(q);
					if (dest) void navigate(tab, dest);
				});

				const snippet = document.createElement('div');
				snippet.className = 'vibe-australis-snippet';
				const snippetText = document.createElement('p');
				snippetText.className = 'vibe-australis-snippet-text';
				snippetText.append(
					document.createTextNode('vibeBrowser is ready. Browse through Stomp or explore '),
				);
				const featuresLink = document.createElement('button');
				featuresLink.type = 'button';
				featuresLink.className = 'vibe-australis-snippet-link';
				featuresLink.textContent = 'latest features';
				featuresLink.addEventListener('click', () => openToolbarPopover('about', featuresLink));
				snippetText.append(featuresLink, document.createTextNode('.'));
				snippet.append(createStartSnippetIcon(), snippetText);

				hero.append(logo, searchForm, snippet);

				const launcher = document.createElement('div');
				launcher.className = 'vibe-australis-launcher';
				const launcherGroup = document.createElement('div');
				launcherGroup.className = 'vibe-australis-launcher-group';
				const makeLauncherBtn = (
					label: string,
					kind: 'downloads' | 'bookmarks' | 'history' | 'addons' | 'sync' | 'options',
					onClick: (btn: HTMLButtonElement) => void,
				): HTMLButtonElement => {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'vibe-australis-launcher-btn';
					const text = document.createElement('span');
					text.textContent = label;
					btn.append(createLauncherSvg(kind), text);
					btn.addEventListener('click', () => onClick(btn));
					return btn;
				};
				launcherGroup.append(
					makeLauncherBtn('Downloads', 'downloads', () => openToolbarPopover('downloads', downloadsBtn)),
					makeLauncherBtn('Bookmarks', 'bookmarks', () => openToolbarPopover('bookmarks', bookmarksBtn)),
					makeLauncherBtn('History', 'history', (btn) => openToolbarPopover('history', btn)),
					makeLauncherBtn('Add-ons', 'addons', (btn) => openToolbarPopover('addons', btn)),
					makeLauncherBtn('Sync', 'sync', (btn) => openToolbarPopover('sync', btn)),
					makeLauncherBtn('Options', 'options', (btn) => openToolbarPopover('options', btn)),
				);

				const launcherDivider = document.createElement('span');
				launcherDivider.className = 'vibe-australis-launcher-divider';
				launcherDivider.setAttribute('aria-hidden', 'true');

				const restoreBtn = document.createElement('button');
				restoreBtn.type = 'button';
				restoreBtn.className = 'vibe-australis-restore-btn';
				const restoreText = document.createElement('span');
				restoreText.textContent = 'Restore Previous Session';
				restoreBtn.append(createLauncherSvg('restore'), restoreText);
				restoreBtn.addEventListener('click', () => {
					if (closedTabs.length) {
						reopenClosedTab();
					} else if (visitHistory.length) {
						void navigate(tab, visitHistory[0].url);
					} else {
						openToolbarPopover('history', restoreBtn);
					}
				});

				launcher.append(launcherGroup, launcherDivider, restoreBtn);
				page.append(wordmark, hero, launcher);
				tab.home.replaceChildren(page);
			};
			// Moves another window's live iframe into this tab's panel in place of
			// its fresh one. Returns false, leaving the source untouched, when the
			// atomic move is unavailable so the caller can reload by URL instead.
			const adoptTab = (tab: BrowserTab, live: LiveTabTransfer, restored: DockTab): boolean => {
				if(!live.available())return false;
				if(live.host){
					// a host's tab (an embedded desktop) needs no reload either way: its element
					// moves into this panel first, so the source can drop its own panel, or the
					// host keeps it and this window lays it over the panel (bindHost)
					const host = live.host;
					placeFrame(tab.panel, host.element);
					live.release();
					bindHost(tab, host);
					return true;
				}
				const panel: MovableParent = tab.panel;
				if(typeof panel.moveBefore !== 'function')return false;
				try {
					panel.moveBefore(live.iframe, tab.iframe);
				}catch {
					return false;
				}
				if(live.iframe.parentNode !== tab.panel)return false;
				const {frame, owner, runner} = live.release();
				if (tab.bridgeLoad) tab.iframe.removeEventListener('load', tab.bridgeLoad);
				tab.iframe.remove();
				tab.iframe = live.iframe;
				if (tab.bridgeLoad) tab.iframe.addEventListener('load', tab.bridgeLoad);
				tab.url = restored.url;
				tab.title = restored.title;
				tab.favicon = restored.favicon;
				if(tab.url)tab.iframe.hidden = false;
				tab.home.hidden = !tab.iframe.hidden;
				if (runner) {
					tab.runner = runner;
					if (runner.ready && pageZoom !== 1) runner.post({ type: 'zoom', zoom: pageZoom });
				} else if (frame && owner) bindFrame(tab, frame, owner);
				else if (!useCrossOriginRunner()) void connect(tab).catch(() => { /* the page stays usable without proxy metadata */ });
				attachDocument(tab);
				applyPageZoom();
				return true;
			};
			// restored: a tab another window hands over; adopted: a host's tab, already open
			const createTab = (target?: string, foreground = true, restored?: DockTab, adopted?: HostTab) => {
				if (closed) return;
				const id = ++nextBrowserTabId;
				// a host's tab arrives as it is, at once: it is already open
				chromeTabs.addTab({id: String(id), title: AUSTRALIS_START_TITLE, favicon: foxFaviconDataUrl}, {
					animate: !adopted && !reducedMotion.matches, background: true,
				});
				const button = chromeTabs.tabEls.at(-1);
				if(!button)throw new Error('Chrome Tabs did not create its tab');
				button.classList.add('vibe-browser-tab');
				button.id = 'vibe-browser-tab-' + id;
				button.setAttribute('role', 'tab');
				button.setAttribute('aria-selected', 'false');
				button.tabIndex = -1;
				const icon = button.querySelector<HTMLElement>('.chrome-tab-favicon');
				const label = button.querySelector<HTMLElement>('.chrome-tab-title');
				const close = button.querySelector<HTMLElement>('.chrome-tab-close');
				if(!icon || !label || !close)throw new Error('Chrome Tabs template is incomplete');
				close.classList.add('vibe-browser-tab-close');
				close.setAttribute('role', 'button');
				close.tabIndex = 0;
				close.title = 'Close tab (Ctrl+W)';
				close.setAttribute('aria-label', 'Close tab');
				const panel = document.createElement('div');
				panel.className = 'vibe-browser-panel';
				panel.id = 'vibe-browser-panel-' + id;
				panel.style.contain = 'layout style';
				panel.hidden = true;
				button.setAttribute('aria-controls', panel.id);
				const iframe = document.createElement('iframe');
				iframe.className = 'vibe-browser-frame';
				iframe.title = 'Browser tab';
				iframe.referrerPolicy = 'no-referrer';
				iframe.allow = 'pointer-lock; autoplay; gamepad; fullscreen; clipboard-read; clipboard-write; accelerometer; gyroscope; xr-spatial-tracking; microphone; camera; display-capture; screen-wake-lock; encrypted-media; midi; usb; hid; serial; web-share';
				iframe.allowFullscreen = true;
				iframe.style.contain = 'layout style';
				iframe.hidden = true;
				const home = document.createElement('div');
				home.className = 'vibe-browser-home';
				const errorPage = browserErrorPage(null, '');
				errorPage.hidden = true;
				panel.append(iframe, home, errorPage);
				const tab: BrowserTab = {
					id, button, label, icon, close, panel, iframe, home, errorPage,
					frame: null, owner: null, runner: null, connection: null, frameNavigate: null, frameLoad: null, bridgeLoad: null,
					innerDocument: null, url: null, title: AUSTRALIS_START_TITLE,
					favicon: foxFaviconDataUrl, request: 0, metadataRequest: 0, lastMetadataUrl: null, metadataTimer: 0, closed: false, pinned: false,
					host: null, unbindHost: null,
				};
				tab.bridgeLoad = () => attachDocument(tab);
				iframe.addEventListener('load', tab.bridgeLoad);
				// a host tab's panel is out of sight when hidden, never out of layout: a frame
				// that loses its box loses its scroll position
				if(browserHost)panel.classList.add('vibe-browser-hosted');
				tabs.push(tab);
				display.append(panel);
				button.addEventListener('click', (event) => {
					if(event.target instanceof Element && event.target.closest('.chrome-tab-close'))return;
					switchTab(tab);
				});
				button.addEventListener('contextmenu', (event) => openTabMenu(tab, event));
				button.addEventListener('dragover', (event) => {
					if(event.dataTransfer?.types.includes('text/uri-list'))event.preventDefault();
				});
				button.addEventListener('drop', (event) => {
					const raw = event.dataTransfer?.getData('text/uri-list');
					const destination = raw ? resolveAddress(raw) : null;
					if(!destination)return;
					event.preventDefault();
					switchTab(tab);
					void navigate(tab, destination);
				});
				button.addEventListener('keydown', (event) => {
					if(event.target !== button)return;
					if(event.key === 'Enter' || event.key === ' '){
						event.preventDefault();
						switchTab(tab);
					}
				});
				// Intercept before the package's bubbling close handler so the
				// app can dispose its STomp frame before removing the tab.
				close.addEventListener('click', (event) => {
					event.preventDefault();
					event.stopImmediatePropagation();
					closeTab(tab);
				}, true);
				close.addEventListener('keydown', (event) => {
					if(event.key !== 'Enter' && event.key !== ' ')return;
					event.preventDefault();
					event.stopPropagation();
					closeTab(tab);
				});
				const live = restored ? liveTabs.get(restored) : undefined;
				if(restored)liveTabs.delete(restored);
				const transferred = !!restored && !!live && adoptTab(tab, live, restored);
				if(foreground || !active)switchTab(tab);
				if(adopted)bindHost(tab, adopted);
				if (transferred || adopted) {
					// The adopted iframe already shows its page, so never navigate it again.
					if(!tab.url && !tab.host)void renderHome(tab);
				} else {
					if (!useCrossOriginRunner()) {
						void connect(tab).catch((error: unknown) => {
							if (!closed && !tab.closed && !target && tab.request === 0) showError(tab, null, error);
						});
					}
					if (target) {
						const destination = resolveAddress(target);
						if (destination) void navigate(tab, destination);
						else void renderHome(tab);
					} else {
						void renderHome(tab);
						if(foreground)address.focus();
					}
				}
				if(restored && !tab.host) {
					tab.title = restored.title;
					tab.favicon = restored.favicon;
					updateTab(tab);
				}
				return tab;
			};
			const onFramePointer = () => {
				win.focus();
			};
			let pageZoom = 1;
			const applyPageZoom = () => {
				panelZoomReset.textContent = `${Math.round(pageZoom * 100)}%`;
				for(const tab of tabs){
					if(pageZoom === 1)tab.home.style.removeProperty('zoom');
					else tab.home.style.zoom = String(pageZoom);
					if(pageZoom === 1 && tab.home.style.length === 0)tab.home.removeAttribute('style');
					if(tab.runner?.ready)tab.runner.post({ type: 'zoom', zoom: pageZoom });
					try {
						const doc = tabDocument(tab);
						if(doc){
							if(pageZoom === 1)doc.documentElement.style.removeProperty('zoom');
							else doc.documentElement.style.zoom = String(pageZoom);
						}
					}catch {
						// Proxied documents may not expose their DOM until navigation completes.
					}
				}
				if(pageZoom === 1){
					for(const node of [root, ...root.querySelectorAll<HTMLElement>('.vibe-browser-display, .vibe-browser-panel, .vibe-browser-frame')]){
						if(node.style.length === 0)node.removeAttribute('style');
					}
				}
			};
			const adjustZoom = (delta: number | 'reset') => {
				pageZoom = delta === 'reset' ? 1 : Math.min(2, Math.max(0.5, Math.round((pageZoom + delta) * 10) / 10));
				applyPageZoom();
			};
			const openFindBar = () => {
				findBar.hidden = false;
				findInput.focus();
				findInput.select();
			};
			const closeFindBar = () => {
				findBar.hidden = true;
				findStatus.textContent = '';
			};
			const runFind = (backwards = false) => {
				const term = findInput.value;
				if (!term) {
					findStatus.textContent = '';
					return;
				}
				const targetWin = (active && !active.iframe.hidden ? active.iframe.contentWindow : null) ?? window;
				const finder = (targetWin as Window & { find?: (q: string, c?: boolean, b?: boolean, w?: boolean) => boolean }).find;
				if (typeof finder === 'function') {
					try {
						const found = finder.call(targetWin, term, false, backwards, true);
						findStatus.textContent = found ? '' : 'Phrase not found';
						return;
					} catch {
						// Cross-origin frame cannot be searched directly.
					}
				}
				findStatus.textContent = 'Unavailable on this page';
			};
			const toggleBookmarksToolbar = () => {
				bookmarksBar.hidden = !bookmarksBar.hidden;
				if (!bookmarksBar.hidden) layoutBookmarks();
			};
			const positionPopup = (popup: HTMLElement, anchor: HTMLElement, alignRight = true) => {
				popup.style.maxHeight = '';
				const bounds = root.getBoundingClientRect();
				const rect = anchor.getBoundingClientRect();
				const popRect = popup.getBoundingClientRect();
				const spaceBelow = Math.floor(bounds.height - (rect.bottom - bounds.top) - 10);
				const spaceAbove = Math.floor((rect.top - bounds.top) - 10);
				const below = popRect.height <= spaceBelow || spaceBelow >= spaceAbove;
				let top: number;
				let availHeight: number;
				if (below) {
					top = Math.round(rect.bottom - bounds.top + 2);
					availHeight = Math.max(160, Math.floor(bounds.height - top - 8));
				} else {
					availHeight = Math.max(160, spaceAbove);
					const usedHeight = Math.min(popRect.height, availHeight);
					top = Math.max(6, Math.round(rect.top - bounds.top - usedHeight - 4));
				}
				const rawLeft = alignRight ? rect.right - bounds.left - popRect.width : rect.left - bounds.left;
				const left = Math.round(Math.max(4, Math.min(rawLeft, Math.max(4, bounds.width - popRect.width - 4))));
				popup.style.left = `${left}px`;
				popup.style.top = `${top}px`;
				if (popRect.height > availHeight) {
					popup.style.maxHeight = `${availHeight}px`;
				}
			};
			const openToolbarPopover = (
				kind: 'bookmarks' | 'downloads' | 'history' | 'pocket' | 'addons' | 'sync' | 'options' | 'about',
				anchor: HTMLElement,
			) => {
				if (!toolbarPopover.hidden && activePopoverKind === kind) {
					dismissToolbarPopover();
					return;
				}
				dismissTabMenu();
				updateMenu(false);
				activePopoverKind = kind;
				toolbarPopover.replaceChildren();
				const header = document.createElement('div');
				header.className = 'vibe-browser-popover-header';
				const body = document.createElement('div');
				body.className = 'vibe-browser-popover-body';

				const addActionItem = (label: string, onClick: () => void, iconSrc?: string, sub?: string) => {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.className = 'vibe-browser-popover-item';
					if (iconSrc) {
						const img = document.createElement('img');
						img.src = iconSrc;
						img.alt = '';
						img.width = 16;
						img.height = 16;
						img.onerror = () => { img.onerror = null; img.src = browserFallbackIcon(); };
						btn.append(img);
					}
					const textWrap = document.createElement('span');
					textWrap.className = 'vibe-browser-popover-item-text';
					textWrap.textContent = label;
					btn.append(textWrap);
					if (sub) {
						const meta = document.createElement('span');
						meta.className = 'vibe-browser-popover-item-sub';
						meta.textContent = sub;
						btn.append(meta);
					}
					btn.addEventListener('click', () => {
						dismissToolbarPopover();
						onClick();
					});
					body.append(btn);
				};

				if (kind === 'bookmarks') {
					header.textContent = 'Bookmarks';
					bookmarksBtn.setAttribute('aria-expanded', 'true');
					bookmarksBtn.classList.add('is-open');
					const current = activeUrl();
					if (current) {
						const isSaved = bookmarks.some((item) => item.url === current);
						addActionItem(isSaved ? 'Remove This Page from Bookmarks' : 'Bookmark This Page', () => star.click());
					}
					addActionItem(bookmarksBar.hidden ? 'Show Bookmarks Toolbar' : 'Hide Bookmarks Toolbar', toggleBookmarksToolbar);
					const sep = document.createElement('div');
					sep.className = 'vibe-browser-popover-sep';
					body.append(sep);
					const builtinUrls = new Set(defaultStompBookmarks.map((b) => b.url));
					const allBookmarks = [...bookmarks, ...defaultStompBookmarks.filter((b) => !bookmarks.some((x) => x.url === b.url))];
					if (!allBookmarks.length) {
						const empty = document.createElement('div');
						empty.className = 'vibe-browser-popover-empty';
						empty.textContent = 'No bookmarks saved yet.';
						body.append(empty);
					} else {
						for (const bm of allBookmarks) {
							addActionItem(
								bm.title,
								() => {
									if (active) void navigate(active, bm.url);
									else createTab(bm.url);
								},
								bookmarkIcon(bm),
								builtinUrls.has(bm.url) ? 'Shortcut' : undefined,
							);
						}
					}
				} else if (kind === 'downloads') {
					header.textContent = 'Downloads';
					downloadsBtn.classList.add('is-open');
					if (!downloadsList.length) {
						const empty = document.createElement('div');
						empty.className = 'vibe-browser-popover-empty';
						empty.textContent = 'There are no downloads.';
						body.append(empty);
					} else {
						for (const dl of downloadsList) {
							const row = document.createElement('div');
							row.className = 'vibe-browser-popover-item';
							row.style.display = 'flex';
							row.style.alignItems = 'center';
							row.style.justifyContent = 'space-between';
							row.style.gap = '8px';
							const meta = document.createElement('div');
							meta.style.minWidth = '0';
							meta.style.flex = '1 1 auto';
							const titleEl = document.createElement('div');
							titleEl.textContent = dl.name;
							titleEl.style.overflow = 'hidden';
							titleEl.style.textOverflow = 'ellipsis';
							titleEl.style.whiteSpace = 'nowrap';
							const subEl = document.createElement('div');
							subEl.style.fontSize = '11px';
							subEl.style.opacity = '0.72';
							subEl.textContent = `${formatDownloadSize(dl.size)} - ${new Date(dl.time).toLocaleTimeString()}`;
							meta.append(titleEl, subEl);
							const redlBtn = document.createElement('button');
							redlBtn.type = 'button';
							redlBtn.textContent = 'Re-download';
							redlBtn.style.flex = '0 0 auto';
							redlBtn.addEventListener('click', (ev) => {
								ev.stopPropagation();
								triggerBlobOrUrlDownload(dl);
							});
							row.append(meta, redlBtn);
							body.append(row);
						}
						const sep = document.createElement('div');
						sep.className = 'vibe-browser-popover-sep';
						body.append(sep);
						addActionItem('Clear Downloads', () => {
							clearDownloadsList();
							dismissToolbarPopover();
							openToolbarPopover('downloads', downloadsBtn);
						});
					}
				} else if (kind === 'history') {
					header.textContent = 'Recent History';
					if (closedTabs.length) {
						addActionItem('Reopen Closed Tab', () => reopenClosedTab(), undefined, 'Ctrl+Shift+T');
						const sep = document.createElement('div');
						sep.className = 'vibe-browser-popover-sep';
						body.append(sep);
					}
					if (!visitHistory.length) {
						const empty = document.createElement('div');
						empty.className = 'vibe-browser-popover-empty';
						empty.textContent = 'No pages visited in this session yet.';
						body.append(empty);
					} else {
						for (const entry of visitHistory.slice(0, 15)) {
							addActionItem(entry.title, () => {
								if (active) void navigate(active, entry.url);
								else createTab(entry.url);
							}, entry.icon);
						}
						const sep = document.createElement('div');
						sep.className = 'vibe-browser-popover-sep';
						body.append(sep);
						addActionItem('Clear Recent History', () => {
							visitHistory.length = 0;
						});
					}
				} else if (kind === 'pocket') {
					header.textContent = 'Reading List';
					pocketBtn.classList.add('is-open');
					const current = activeUrl();
					if (current && active) {
						const idx = readingList.findIndex((item) => item.url === current);
						addActionItem(
							idx >= 0 ? 'Remove Current Page from Reading List' : 'Save Current Page to Reading List',
							() => {
								if (idx >= 0) readingList.splice(idx, 1);
								else readingList.unshift({ url: current, title: active?.title || current, icon: active?.favicon || browserFallbackIcon() });
								saveReadingList(readingList);
								updateActive();
							},
						);
						const sep = document.createElement('div');
						sep.className = 'vibe-browser-popover-sep';
						body.append(sep);
					}
					if (!readingList.length) {
						const empty = document.createElement('div');
						empty.className = 'vibe-browser-popover-empty';
						empty.textContent = 'Save articles and pages to read later.';
						body.append(empty);
					} else {
						for (const item of readingList) {
							addActionItem(item.title, () => {
								if (active) void navigate(active, item.url);
								else createTab(item.url);
							}, item.icon);
						}
					}
				} else if (kind === 'addons') {
					header.textContent = 'Add-ons & Installed Apps';
					const sites = installedSites();
					if (!sites.length) {
						const empty = document.createElement('div');
						empty.className = 'vibe-browser-popover-empty';
						empty.textContent = 'No installed web apps yet. Visit a site and use Install PWA or Install STomp app.';
						body.append(empty);
					} else {
						for (const site of sites) {
							addActionItem(site.title, () => launchSiteWindow(site), siteIcon(site.icon, site.startUrl || site.url));
						}
					}
				} else if (kind === 'sync') {
					header.textContent = 'vibeBrowser & Profile Sync';
					const status = googleDrive.getStatus();
					const info = document.createElement('div');
					info.className = 'vibe-browser-popover-empty';
					if (status.connected) {
						const who = status.email || status.displayName || 'Connected Google account';
						const last = status.lastSyncAt
							? `Last synced ${new Date(status.lastSyncAt).toLocaleTimeString()}`
							: 'Not synced yet';
						const stateText =
							status.syncStatus === 'syncing'
								? 'Syncing...'
								: status.syncStatus === 'error'
									? `Sync error: ${status.lastError || 'unknown'}`
									: last;
						info.textContent = `${who} (${status.syncEnabled ? 'Auto-sync on' : 'Auto-sync off'}). ${stateText}`;
					} else {
						info.textContent = 'Not signed in to Google Drive sync. Bookmarks and profile data are stored locally.';
					}
					body.append(info);
					if (status.connected) {
						addActionItem('Sync Now', () => {
							void googleDrive.syncHomeNow();
						});
					} else {
						addActionItem('Sign In with Google Drive...', () => {
							void googleDrive.launchOAuthFlow({ syncEnabled: true });
						});
					}
					addActionItem('Open Disks & Cloud Sync...', () => {
						openVibeosApp('gnome-disks');
					});
				} else if (kind === 'options') {
					header.textContent = 'Options';
					addActionItem(menubarPinned ? 'Hide Menu Bar' : 'Always Show Menu Bar', () => {
						menubarPinned = !menubarPinned;
						if (!menubarPinned) menubarTempVisible = false;
						syncMenubarVisibility();
					});
					addActionItem(bookmarksBar.hidden ? 'Show Bookmarks Toolbar' : 'Hide Bookmarks Toolbar', toggleBookmarksToolbar);
					addActionItem('Reset Zoom (100%)', () => adjustZoom('reset'));
					addActionItem('Go to Start Page', () => { if (active) goHome(active); });
				} else if (kind === 'about') {
					header.textContent = 'vibeBrowser';
					const info = document.createElement('div');
					info.className = 'vibe-browser-popover-empty';
					info.textContent = 'vibeBrowser with integrated Stomp web proxy. Press Alt for the classic menu bar, Ctrl+T for a new tab, Ctrl+F to find, or Ctrl+Shift+B for the bookmarks toolbar.';
					body.append(info);
				}

				toolbarPopover.append(header, body);
				toolbarPopover.hidden = false;
				positionPopup(toolbarPopover, anchor, true);
			};

			const saveActivePageAs = async () => {
				const current = activeUrl();
				if (!current || !active) return;
				let html = '';
				try {
					html = active.iframe.contentDocument?.documentElement?.outerHTML ?? '';
				} catch {
					html = '';
				}
				if (!html && /^https?:\/\//i.test(current)) {
					try {
						const res = await stompFetch(current);
						if (res.ok) html = await res.text();
					} catch {
						// Fall back to minimal HTML wrapper below.
					}
				}
				if (!html) {
					const esc = (s: string) =>
						s.replace(/[<&>"]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : '&quot;'));
					html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(active.title || current)}</title></head><body><p>Saved from <a href="${esc(current)}">${esc(current)}</a></p></body></html>\n`;
				}
				let rawName = (active.title || '').trim();
				if (!rawName) {
					try {
						const parsed = new URL(current);
						rawName = parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname || 'page';
					} catch {
						rawName = 'page';
					}
				}
				const safeName = rawName.replace(/[\\/:*?"<>|]+/g, '-').replace(/^\.+/, '') || 'page';
				const fileName = /\.(html?|xhtml)$/i.test(safeName) ? safeName : `${safeName}.html`;
				const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
				const entry = recordDownload(fileName, current, blob.size, blob);
				triggerBlobOrUrlDownload(entry);
			};

			const openMenubarDropdown = (menuId: string) => {
				dismissBookmarkMenu();
				dismissInstallPopover();
				dismissToolbarPopover();
				updateMenu(false);
				tabMenu.hidden = true;
				activeMenubarId = menuId;
				const match = menuBarItems.find((item) => item.id === menuId);
				if (!match) return;
				for (const item of menuBarItems) {
					const open = item.id === menuId;
					item.button.classList.toggle('is-open', open);
					item.button.setAttribute('aria-expanded', String(open));
				}
				menuBarDropdown.replaceChildren();
				const addItem = (label: string, onClick: () => void, shortcut = '', disabled = false, checked?: boolean) => {
					const btn = document.createElement('button');
					btn.type = 'button';
					btn.setAttribute('role', 'menuitem');
					btn.disabled = disabled;
					const left = document.createElement('span');
					left.className = 'vibe-menubar-dd-label';
					left.textContent = checked === undefined ? label : `${checked ? '✓ ' : '   '}${label}`;
					btn.append(left);
					if (shortcut) {
						const sc = document.createElement('span');
						sc.className = 'vibe-menubar-dd-shortcut';
						sc.textContent = shortcut;
						btn.append(sc);
					}
					btn.addEventListener('click', () => {
						dismissMenubarDropdown(true);
						onClick();
					});
					menuBarDropdown.append(btn);
				};
				const addSep = () => {
					const sep = document.createElement('div');
					sep.className = 'vibe-menubar-dd-sep';
					sep.setAttribute('role', 'separator');
					menuBarDropdown.append(sep);
				};

				const current = activeUrl();
				if (menuId === 'file') {
					addItem('New Tab', () => createTab(), 'Ctrl+T');
					addItem('New Window', () => api.openBrowser(), 'Ctrl+N');
					addItem('Open Location...', () => { address.focus(); address.select(); }, 'Ctrl+L');
					addSep();
					addItem('Close Tab', () => { if (active) closeTab(active); }, 'Ctrl+W', !active);
					addItem('Save Page As...', () => {
						void saveActivePageAs();
					}, 'Ctrl+S', !current);
					addItem('Print...', () => {
						try { active?.iframe.contentWindow?.print(); } catch { window.print(); }
					}, 'Ctrl+P');
					addSep();
					addItem('Open in External Browser', () => {
						if (current) window.open(current, '_blank', 'noopener,noreferrer');
					}, '', !current);
					addItem('Exit', () => win.close(), 'Ctrl+Q');
				} else if (menuId === 'edit') {
					addItem('Undo', () => { try { document.execCommand('undo'); } catch { /* noop */ } }, 'Ctrl+Z');
					addItem('Redo', () => { try { document.execCommand('redo'); } catch { /* noop */ } }, 'Ctrl+Y');
					addSep();
					addItem('Cut', () => { void performClipboardAction('cut'); }, 'Ctrl+X');
					addItem('Copy', () => { void performClipboardAction('copy'); }, 'Ctrl+C');
					addItem('Paste', () => { void performClipboardAction('paste'); }, 'Ctrl+V');
					addItem('Select All', () => { try { document.execCommand('selectAll'); } catch { /* noop */ } }, 'Ctrl+A');
					addSep();
					addItem('Find', () => openFindBar(), 'Ctrl+F');
				} else if (menuId === 'view') {
					addItem('Menu Bar', () => {
						menubarPinned = !menubarPinned;
						menubarTempVisible = menubarPinned;
						syncMenubarVisibility();
					}, '', false, menubarPinned);
					addItem('Bookmarks Toolbar', toggleBookmarksToolbar, 'Ctrl+Shift+B', false, !bookmarksBar.hidden);
					addSep();
					addItem('Stop', () => void command('stop'), 'Esc', !active?.button.classList.contains('is-loading'));
					addItem('Reload', () => void command('reload'), 'Ctrl+R', reload.disabled);
					addSep();
					addItem('Zoom In', () => adjustZoom(0.1), 'Ctrl++');
					addItem('Zoom Out', () => adjustZoom(-0.1), 'Ctrl+-');
					addItem('Reset Zoom', () => adjustZoom('reset'), 'Ctrl+0');
					addSep();
					addItem(
						'Full Screen',
						() => win.toggleFullscreen?.() ?? win.toggleMaximize(),
						'F11',
						false,
						win.isFullscreen?.() ?? win.isMaximized(),
					);
				} else if (menuId === 'history') {
					addItem('Back', () => void command('back'), 'Alt+Left', back.disabled);
					addItem('Forward', () => void command('forward'), 'Alt+Right', forward.disabled);
					addItem('Home', () => { if (active) goHome(active); }, 'Alt+Home');
					addSep();
					addItem('Reopen Closed Tab', () => reopenClosedTab(), 'Ctrl+Shift+T', closedTabs.length === 0);
					if (visitHistory.length) {
						addSep();
						for (const entry of visitHistory.slice(0, 10)) {
							addItem(entry.title.slice(0, 44), () => {
								if (active) void navigate(active, entry.url);
								else createTab(entry.url);
							});
						}
						addSep();
						addItem('Clear Recent History', () => { visitHistory.length = 0; });
					}
				} else if (menuId === 'bookmarks') {
					addItem(
						current && bookmarks.some((b) => b.url === current) ? 'Remove Bookmark' : 'Bookmark This Page',
						() => star.click(),
						'Ctrl+D',
						!current,
					);
					addItem('Bookmarks Toolbar', toggleBookmarksToolbar, 'Ctrl+Shift+B', false, !bookmarksBar.hidden);
					if (bookmarks.length) {
						addSep();
						for (const bm of bookmarks.slice(0, 14)) {
							addItem(bm.title.slice(0, 44), () => {
								if (active) void navigate(active, bm.url);
								else createTab(bm.url);
							});
						}
					}
				} else if (menuId === 'tools') {
					addItem('Downloads', () => openToolbarPopover('downloads', downloadsBtn), 'Ctrl+J');
					addItem('Add-ons', () => openToolbarPopover('addons', menuToggle), 'Ctrl+Shift+A');
					addItem('Reading List', () => openToolbarPopover('pocket', pocketBtn));
					if (!browserHost) {
						addSep();
						addItem('Install STomp App', () => void install('stomp'), '', !current);
						addItem('Install PWA', () => openInstallPopover(), '', !current);
					}
					addSep();
					addItem('Options', () => openToolbarPopover('options', menuToggle));
				} else if (menuId === 'help') {
					addItem('vibeBrowser Start Page', () => { if (active) goHome(active); });
					addItem('Latest Features', () => openToolbarPopover('about', menuToggle));
					addSep();
					addItem('About vibeBrowser', () => openToolbarPopover('about', menuToggle));
				}

				menuBarDropdown.hidden = false;
				positionPopup(menuBarDropdown, match.button, false);
			};

			for (const item of menuBarItems) {
				item.button.addEventListener('click', (event) => {
					event.stopPropagation();
					if (activeMenubarId === item.id && !menuBarDropdown.hidden) {
						dismissMenubarDropdown(false);
					} else {
						openMenubarDropdown(item.id);
					}
				});
				item.button.addEventListener('pointerenter', () => {
					if (activeMenubarId && activeMenubarId !== item.id && !menuBarDropdown.hidden) {
						openMenubarDropdown(item.id);
					}
				});
			}

			// Populate Australis 3-column Panel Menu grid
			panelGrid.append(
				makePanelTile('New Window', createSvgIcon('0 0 24 24', '<rect x="3" y="4" width="18" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3 9h18M12 12v5M9.5 14.5h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>', 24), () => {
					updateMenu(false);
					api.openBrowser();
				}),
				makePanelTile('Save Page', createSvgIcon('0 0 24 24', '<path d="M12 4v11M7.5 11.5L12 16l4.5-4.5M5 19h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>', 24), () => {
					updateMenu(false);
					void saveActivePageAs();
				}),
				makePanelTile('Print', createSvgIcon('0 0 24 24', '<path d="M7 8V4h10v4M6 16H4v-5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5h-2M7 14h10v6H7z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>', 24), () => {
					updateMenu(false);
					try { active?.iframe.contentWindow?.print(); } catch { window.print(); }
				}),
				makePanelTile('History', createSvgIcon('0 0 24 24', '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.5V12l3.4 2.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>', 24), () => {
					updateMenu(false);
					openToolbarPopover('history', menuToggle);
				}),
				makePanelTile('Full Screen', createSvgIcon('0 0 24 24', '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>', 24), () => {
					updateMenu(false);
					win.toggleFullscreen?.() ?? win.toggleMaximize();
				}),
				makePanelTile('Find', createSvgIcon('0 0 24 24', '<circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15 15l5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>', 24), () => {
					updateMenu(false);
					openFindBar();
				}),
				makePanelTile('Options', createSvgIcon('0 0 24 24', '<circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>', 24), () => {
					updateMenu(false);
					openToolbarPopover('options', menuToggle);
				}),
				makePanelTile('Add-ons', createSvgIcon('0 0 24 24', '<path d="M10.2 4.5a2 2 0 1 1 3.6 0V6h3.2a1 1 0 0 1 1 1v3.2h1.5a2 2 0 1 1 0 3.6H18V17a1 1 0 0 1-1 1h-3.2v-1.5a2 2 0 1 0-3.6 0V18H7a1 1 0 0 1-1-1v-3.2h1.5a2 2 0 1 0 0-3.6H6V7a1 1 0 0 1 1-1h3.2z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>', 24), () => {
					updateMenu(false);
					openToolbarPopover('addons', menuToggle);
				}),
				makePanelTile('Menu Bar', createSvgIcon('0 0 24 24', '<rect x="3.5" y="4.5" width="17" height="15" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M3.5 9h17M6.5 6.8h2.5M11 6.8h2.5M15.5 6.8h2.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>', 24), () => {
					updateMenu(false);
					menubarPinned = !menubarPinned;
					menubarTempVisible = menubarPinned;
					syncMenubarVisibility();
				}),
			);

			panelCut.addEventListener('click', () => { updateMenu(false); void performClipboardAction('cut'); });
			panelCopy.addEventListener('click', () => { updateMenu(false); void performClipboardAction('copy'); });
			panelPaste.addEventListener('click', () => { updateMenu(false); void performClipboardAction('paste'); });
			panelZoomOut.addEventListener('click', () => adjustZoom(-0.1));
			panelZoomReset.addEventListener('click', () => adjustZoom('reset'));
			panelZoomIn.addEventListener('click', () => adjustZoom(0.1));
			panelCustomize.addEventListener('click', () => { updateMenu(false); toggleBookmarksToolbar(); });
			panelHelp.addEventListener('click', () => { updateMenu(false); openToolbarPopover('about', menuToggle); });
			panelQuit.addEventListener('click', () => { updateMenu(false); win.close(); });

			findClose.addEventListener('click', closeFindBar);
			findPrev.addEventListener('click', () => runFind(true));
			findNext.addEventListener('click', () => runFind(false));
			findInput.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					event.preventDefault();
					runFind(event.shiftKey);
				} else if (event.key === 'Escape') {
					event.preventDefault();
					closeFindBar();
				}
			});

			const runSearchBar = () => {
				const query = searchInput.value.trim();
				if (!query) {
					searchInput.focus();
					return;
				}
				const targetUrl = `https://duckduckgo.com/?q=${encodeURIComponent(query)}`;
				if (active) void navigate(active, targetUrl);
				else createTab(targetUrl);
			};
			searchInput.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					event.preventDefault();
					event.stopPropagation();
					runSearchBar();
				}
			});
			searchGoBtn.addEventListener('click', runSearchBar);
			identityBadge.addEventListener('click', () => {
				if (!activeUrl()) {
					openToolbarPopover('about', identityBadge);
				} else {
					address.focus();
					address.select();
				}
			});
			bookmarksBtn.addEventListener('click', () => openToolbarPopover('bookmarks', bookmarksBtn));
			downloadsBtn.addEventListener('click', () => openToolbarPopover('downloads', downloadsBtn));
			homeBtn.addEventListener('click', () => {
				if (active) goHome(active);
			});
			pocketBtn.addEventListener('click', () => openToolbarPopover('pocket', pocketBtn));

			const onKeyUp = (event: KeyboardEvent) => {
				if (closed || !win.element.classList.contains('vo-active')) return;
				if (event.key === 'Alt' && altSoloPending) {
					altSoloPending = false;
					event.preventDefault();
					if (!menubarPinned) {
						menubarTempVisible = !menubarTempVisible;
						syncMenubarVisibility();
					} else if (!menuBarDropdown.hidden) {
						dismissMenubarDropdown(false);
					}
				}
			};

			const onShortcut = (event: KeyboardEvent) => {
				if (closed || !win.element.classList.contains('vo-active'))return;
				if (event.currentTarget === document && document.activeElement !== document.body && !win.element.contains(document.activeElement)) return;
				const key = event.key.toLowerCase();
				const ctrl = event.ctrlKey || event.metaKey;
				const handled = () => {
					event.preventDefault();
					event.stopPropagation();
				};
				if (event.key === 'Alt' && !ctrl && !event.shiftKey) {
					if (!event.repeat) altSoloPending = true;
					return;
				}
				if (altSoloPending) altSoloPending = false;
				if(key === 'escape' && !ctrl && !event.altKey){
					if(!installPopover.hidden){handled();dismissInstallPopover(true);}
					else if(!menuBarDropdown.hidden){handled();dismissMenubarDropdown(true);}
					else if(!toolbarPopover.hidden){handled();dismissToolbarPopover();}
					else if(!bookmarkMenu.hidden){handled();dismissBookmarkMenu();bookmarkOverflow.focus();}
					else if(!tabMenu.hidden){handled();dismissTabMenu();}
					else if(!menu.hidden){handled();updateMenu(false);}
					else if(!findBar.hidden){handled();closeFindBar();}
					else if(!menuBar.hidden && !menubarPinned){handled();menubarTempVisible = false;syncMenubarVisibility();}
					return;
				}
				if(key === 'f5' && !ctrl){handled();void command('reload');return;}
				if(key === 'f11' && !ctrl){handled();win.toggleFullscreen?.() ?? win.toggleMaximize();return;}
				if(event.altKey && !ctrl && !event.shiftKey){
					const menubarMatch = menuBarItems.find((item) => item.key === key);
					if (menubarMatch) {
						handled();
						menubarTempVisible = true;
						syncMenubarVisibility();
						openMenubarDropdown(menubarMatch.id);
						return;
					}
					if(key === 'd'){handled();address.focus();address.select();}
					else if(key === 'home' && active){handled();goHome(active);}
					else if(key === 'arrowleft'){handled();void command('back');}
					else if(key === 'arrowright'){handled();void command('forward');}
					return;
				}
				if(!ctrl || event.altKey)return;
				if(key === 't' && event.shiftKey){
					handled();
					reopenClosedTab();
				}else if(key === 't'){
					handled();
					createTab();
				}else if(key === 'n' && !event.shiftKey){
					handled();
					api.openBrowser();
				}else if(key === 'w' && active){
					handled();
					closeTab(active);
				}else if(key === 'tab' && active){
					handled();
					if(tabs.length > 1){
						syncTabOrder();
						const index = tabs.indexOf(active);
						switchTab(tabs[(index + tabs.length + (event.shiftKey ? -1 : 1)) % tabs.length]);
					}
				}else if(event.shiftKey && (key === 'pageup' || key === 'pagedown') && active){
					handled();
					syncTabOrder();
					moveTab(active, tabs.indexOf(active) + (key === 'pageup' ? -1 : 1));
				}else if(key >= '1' && key <= '9' && !event.shiftKey){
					handled();
					syncTabOrder();
					const index = key === '9' ? tabs.length - 1 : Number(key) - 1;
					if(tabs[index])switchTab(tabs[index]);
				}else if(key === 'l'){
					handled();
					address.focus();
					address.select();
				}else if(key === 'k'){
					handled();
					searchInput.focus();
					searchInput.select();
				}else if(key === 'f' && !event.shiftKey){
					handled();
					openFindBar();
				}else if(key === 'r'){
					handled();
					void command('reload');
				}else if(key === 's' && !event.shiftKey && activeUrl()){
					handled();
					void saveActivePageAs();
				}else if(key === 'd' && activeUrl()){
					handled();
					star.click();
				}else if(key === 'b' && event.shiftKey){
					handled();
					toggleBookmarksToolbar();
				}else if(['+', '=', '-', '_', '0'].includes(key)){
					handled();
					adjustZoom(key === '0' ? 'reset' : (key === '-' || key === '_' ? -0.1 : 0.1));
				}
			};
			const navigateCurrent = () => {
				const destination = resolveAddress(address.value);
				if (active && destination) void navigate(active, destination);
			};
			const command = async (name: 'back' | 'forward' | 'reload' | 'stop', hard = false) => {
				dismissTabMenu();
				const tab = active;
				if (tab?.host) {
					if (name === 'reload') tab.host.reload(hard);
					else tab.host[name]();
					return;
				}
				if (!tab) return;
				if (name === 'reload' && !tab.errorPage.hidden && tab.url) {
					await navigate(tab, tab.url);
					return;
				}
				if (tab.runner) {
					tab.runner.post({ type: name, ...(name === 'reload' ? { hard } : {}) });
					return;
				}
				if (name === 'stop') return;
				if (!tab.frame) return;
				try {
					const moved = await tab.frame[name]();
					if (moved && !tab.errorPage.hidden) {
						clearError(tab);
						tab.iframe.hidden = false;
					}
					syncFrame(tab, true);
				} catch (error) {
					// A failed history or reload request must not obscure
					// the page that remains loaded.
					if (!tab.closed && !tab.frame.url) showError(tab, tab.url, error);
					else console.warn('Navigation failed:', error);
				}
			};
			const openInstallPopover = () => {
				const tab = active;
				const current = activeUrl();
				if (!tab || !current || !/^https?:\/\//i.test(current) || browserHost) return;
				dismissTabMenu();
				updateMenu(false);
				installPopoverUrl = current;
				const request = ++installPopoverRequest;
				let defaultTitle = tab.title;
				if (!defaultTitle || defaultTitle === 'New Tab') {
					try { defaultTitle = new URL(current).hostname.replace(/^www\./i, ''); } catch { defaultTitle = current; }
				}
				installIcon.onerror = () => {
					installIcon.onerror = null;
					installIcon.src = browserFallbackIcon();
				};
				installIcon.src = siteIcon(tab.favicon, current);
				installName.value = defaultTitle;
				installUrl.textContent = current;
				installUrl.title = current;
				installError.hidden = true;
				installError.textContent = '';
				installConfirm.disabled = false;
				installConfirm.textContent = 'Install';
				installPopover.hidden = false;
				installAppBtn.setAttribute('aria-expanded', 'true');
				installName.focus();
				installName.select();
				const doc = tabDocument(tab);
				void inspectSite(current, doc).then((info) => {
					if (closed || installPopover.hidden || request !== installPopoverRequest || installPopoverUrl !== current) return;
					const resolved = siteIcon(info.icon, current);
					if (resolved && resolved !== browserFallbackIcon()) {
						installIcon.onerror = () => {
							installIcon.onerror = null;
							installIcon.src = browserFallbackIcon();
						};
						installIcon.src = resolved;
					}
				}).catch(() => { /* keep tab favicon preview */ });
			};
			const confirmInstall = async () => {
				const tab = active;
				const current = installPopoverUrl || activeUrl();
				if (!tab || !current || installConfirm.disabled) return;
				const customTitle = installName.value.trim();
				const doc = tabDocument(tab);
				installConfirm.disabled = true;
				installConfirm.textContent = 'Installing...';
				installError.hidden = true;
				installError.textContent = '';
				try {
					await installSite(current, 'pwa', doc, customTitle ? { title: customTitle } : undefined);
					invalidateInstalledCache();
					if (!closed) {
						dismissInstallPopover();
						for (const other of tabs) {
							if (!other.url && !other.closed) void renderHome(other);
						}
						renderInstalledMenu();
						updateActive();
					}
				} catch (error) {
					if (!closed) {
						installError.textContent = 'Install failed: ' + String(error instanceof Error ? error.message : error);
						installError.hidden = false;
						installConfirm.disabled = false;
						installConfirm.textContent = 'Install';
					}
				}
			};
			const install = async (kind: 'stomp' | 'pwa') => {
				const tab = active;
				const current = activeUrl();
				if (!tab || !current) return;
				const doc = tabDocument(tab);
				installStomp.disabled = true;
				installPwa.disabled = true;
				menuStatus.hidden = false;
				menuStatus.textContent = 'Installing...';
				try {
					const host = api as DesktopAPI & { installWebApp?: (target: string, type: 'stomp' | 'pwa', document?: Document | null) => Promise<unknown> | unknown };
					if (host.installWebApp) await host.installWebApp(current, kind, doc);
					else await installSite(current, kind, doc);
					invalidateInstalledCache();
					if (!closed) {
						menuStatus.textContent = 'Installed successfully';
						renderInstalledMenu();
						for (const other of tabs) {
							if (!other.url && !other.closed) void renderHome(other);
						}
					}
				} catch (error) {
					if (!closed) menuStatus.textContent = 'Install failed: ' + String(error instanceof Error ? error.message : error);
				} finally {
					if (!closed) updateActive();
				}
			};
			toolbar.addEventListener('submit', (event) => {
				event.preventDefault();
				if (!installPopover.hidden) return;
				navigateCurrent();
			});
			installAppBtn.addEventListener('click', () => {
				const current = activeUrl();
				if (!current) return;
				const installed = findInstalledForUrl(current);
				if (installed) {
					dismissInstallPopover();
					launchSiteWindow(installed);
					return;
				}
				if (installPopover.hidden) openInstallPopover();
				else dismissInstallPopover();
			});
			installCancel.addEventListener('click', () => dismissInstallPopover(true));
			installConfirm.addEventListener('click', () => void confirmInstall());
			installName.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					event.preventDefault();
					event.stopPropagation();
					void confirmInstall();
				} else if (event.key === 'Escape') {
					event.preventDefault();
					event.stopPropagation();
					dismissInstallPopover(true);
				}
			});
			back.addEventListener('click', () => void command('back'));
			forward.addEventListener('click', () => void command('forward'));
			reload.addEventListener('click', () => {
				if (active?.button.classList.contains('is-loading')) void command('stop');
				else void command('reload');
			});
			add.addEventListener('click', () => createTab());
			star.addEventListener('click', () => {
				const current = activeUrl();
				if (!current || !active) return;
				const index = bookmarks.findIndex(entry => entry.url === current);
				if (index >= 0) bookmarks.splice(index, 1);
				else bookmarks.unshift({ url: current, title: active.title, icon: active.favicon });
				saveBrowserBookmarks(bookmarks);
				renderBookmarks();
				updateActive();
			});
			menuToggle.addEventListener('click', () => {
				if (!browserHost) return updateMenu(menu.hidden);
				updateMenu(false);
				browserHost.openMenu(menuToggle);
			});
			if (browserHost) {
				tabStrip.addEventListener('contextmenu', (event) => {
					event.preventDefault();
					updateMenu(true);
				});
				win.element.addEventListener('pointerdown', () => {
					if (active?.host) browserHost?.activate(active.host);
				});
			}
			installStomp.addEventListener('click', () => void install('stomp'));
			installPwa.addEventListener('click', () => {
				const current = activeUrl();
				if (!current) return;
				const installed = findInstalledForUrl(current);
				updateMenu(false);
				if (installed) launchSiteWindow(installed);
				else openInstallPopover();
			});
			external.addEventListener('click', () => {
				const current = activeUrl();
				if (current) window.open(current, '_blank', 'noopener,noreferrer');
				updateMenu(false);
			});
			const outside = (event: Event) => {
				const target = event.target as Node;
				if (!menuBar.hidden && !menubarPinned && !menuBar.contains(target) && !menuBarDropdown.contains(target)) {
					dismissMenubarDropdown(true);
				} else if (!menuBarDropdown.hidden && !menuBar.contains(target) && !menuBarDropdown.contains(target)) {
					dismissMenubarDropdown(false);
				}
				if (installPopover.hidden && bookmarkMenu.hidden && tabMenu.hidden && menu.hidden && toolbarPopover.hidden) return;
				if(!installPopover.hidden && !installPopover.contains(target) && !installAppBtn.contains(target))dismissInstallPopover();
				if(!toolbarPopover.hidden && !toolbarPopover.contains(target) && !bookmarksBtn.contains(target) && !downloadsBtn.contains(target) && !pocketBtn.contains(target) && !identityBadge.contains(target))dismissToolbarPopover();
				if(!bookmarkMenu.hidden && !bookmarkMenu.contains(target) && !bookmarkOverflow.contains(target))dismissBookmarkMenu();
				if(!tabMenu.hidden && !tabMenu.contains(target))dismissTabMenu();
				if (!menuWrap.contains(target)) updateMenu(false);
			};
			const dismissAllMenus = () => {
				dismissInstallPopover();
				dismissBookmarkMenu();
				dismissToolbarPopover();
				dismissMenubarDropdown(true);
				dismissTabMenu();
				updateMenu(false);
			};
			const onGlobalDismiss = (event: Event) => {
				const source = (event as CustomEvent<{ source?: unknown }>).detail?.source;
				if (!tabMenu.hidden && source !== tabMenu) dismissTabMenu();
				if (!bookmarkMenu.hidden && source !== bookmarkMenu) dismissBookmarkMenu();
				if (!toolbarPopover.hidden && source !== toolbarPopover) dismissToolbarPopover();
				if (!menuBarDropdown.hidden && source !== menuBarDropdown) dismissMenubarDropdown(true);
				if (!menu.hidden && source !== menu) updateMenu(false);
			};
			const syncBookmarks = () => {
				bookmarks = loadBrowserBookmarks();
				renderBookmarks();
				updateActive();
				for(const tab of tabs)if(!tab.url && !tab.closed)void renderHome(tab);
			};
			const refreshInstalled = () => {
				invalidateInstalledCache();
				updateActive();
				if (!menu.hidden) renderInstalledMenu();
				for (const tab of tabs) {
					if (!tab.url && !tab.closed) void renderHome(tab);
				}
			};
			document.addEventListener('keydown', onShortcut, true);
			document.addEventListener('keyup', onKeyUp, true);
			document.addEventListener('pointerdown', outside, true);
			document.addEventListener('mousedown', outside, true);
			document.addEventListener('contextmenu', outside, true);
			window.addEventListener('blur', dismissAllMenus);
			window.addEventListener('resize', dismissAllMenus);
			window.addEventListener('message', onRunnerMessage);
			window.addEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
			window.addEventListener('storage', syncBookmarks);
			window.addEventListener('vibeos:bookmarks-changed', syncBookmarks);
			window.addEventListener('vibeos:apps-changed', refreshInstalled);
			const registration: BrowserRegistration = {
				element: win.element,
				openTab: (target: string) => { createTab(target); },
				adoptTab: (host, foreground) => { createTab(undefined, foreground, undefined, host); },
				activeHostTab: () => active?.host ?? null,
				z: () => Number(win.element.style.zIndex) || 0,
				runKey: (key) => {
					if (key === 'newTab') createTab();
					else if (key === 'closeTab' && active) closeTab(active);
					else if (key === 'restoreTab') {
						reopenClosedTab();
					} else void command('reload', key === 'hardReload');
				},
				release: () => {
					syncTabOrder();
					const element = win.element;
					const state: HostWindowState = {
						tabs: tabs.flatMap((tab) => tab.host ? [tab.host] : []),
						active: active?.host ?? null,
						bounds: {x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight},
						maximized: win.isMaximized(),
					};
					releasing = true;
					for (const tab of tabs) {
						if (!tab.host) continue;
						tab.unbindHost?.();
						browserHost?.returnTab(tab.host);
					}
					win.close();
					return state;
				},
			};
			browserWindows.add(registration);
			const snapshot = (tab: BrowserTab): DockTab => {
				const item: DockTab = {
					url: tabUrl(tab),
					title: tab.title,
					favicon: tab.favicon,
				};
				const host = tab.host;
				if(host && !tab.closed){
					// a host's tab moves with or without an atomic move (adoptTab)
					liveTabs.set(item, {
						iframe: tab.iframe,
						host,
						available: () => !closed && !tab.closed && tab.host === host && !host.closed(),
						release: () => releaseTab(tab),
					});
				}else if(canMoveFrames() && !tab.closed && tab.errorPage.hidden){
					const iframe = tab.iframe;
					liveTabs.set(item, {
						iframe,
						host: null,
						available: () => !closed && !tab.closed && tab.iframe === iframe && iframe.isConnected,
						release: () => releaseTab(tab),
					});
				}
				return item;
			};
			const group: BrowserDockGroup = {
				window: win,
				strip: tabStrip,
				listTabs: () => {
					syncTabOrder();
					return tabs.filter(tab => !tab.closed).map(snapshot);
				},
				addTabs: (items, clientX) => {
					if(closed || !items.length)return;
					syncTabOrder();
					const insertion = chromeTabs.tabEls.findIndex(tab => {
						const bounds = tab.getBoundingClientRect();
						return clientX < bounds.left + bounds.width / 2;
					});
					const pinnedCount = tabs.filter(tab => !tab.closed && tab.pinned).length;
					const at = Math.max(pinnedCount, insertion === -1 ? tabs.length : insertion);
					for(let i = 0; i < items.length; i++){
						const item = items[i];
						const tab = createTab(item.url ?? undefined, true, item);
						if(!tab)continue;
						const from = chromeTabs.tabEls.indexOf(tab.button);
						if(from !== at + i)chromeTabs.animateTabMove(tab.button, from, at + i);
					}
					syncTabOrder();
				},
			};
			browserDockGroups.set(win.element, group);
			const stopDock = registerBrowserGroup(group);
			const tearOffTab = (event: Event) => {
				if(closed)return;
				const detail = (event as CustomEvent<{
					tabEl: HTMLElement;
					pointerId: number;
					clientX: number;
					clientY: number;
					grabOffset: number;
				}>).detail;
				const tab = tabs.find(item => item.button === detail.tabEl && !item.closed);
				if(!tab)return;
				const openTabs = tabs.filter(item => !item.closed);
				if (openTabs.length <= 1) {
					floatBrowserWindow(group, detail.pointerId, detail.clientX, detail.clientY, detail.grabOffset);
					return;
				}
				const transferred = snapshot(tab);
				const detached = launchBrowser(api, transferred.url ?? undefined, {initialTab: transferred});
				const detachedGroup = browserDockGroups.get(detached.element);
				if(!detachedGroup){
					detached.close();
					return;
				}
				closeTab(tab, false, true);
				floatBrowserWindow(detachedGroup, detail.pointerId, detail.clientX, detail.clientY, detail.grabOffset);
			};
			tabList.addEventListener('tabTearOff', tearOffTab);
			renderBookmarks();
			if (options.tabs?.length) {
				for (const host of options.tabs) createTab(undefined, host === (options.active ?? options.tabs[0]), undefined, host);
			} else createTab(url, true, options.initialTab);
			return () => {
				closed = true;
				stopDrag();
				stopDock();
				tabList.removeEventListener('tabTearOff', tearOffTab);
				layoutObserver.disconnect();
				bookmarkLayoutObserver.disconnect();
				chromeTabs.dispose();
				browserWindows.delete(registration);
				document.removeEventListener('keydown', onShortcut, true);
				document.removeEventListener('focusin', onWindowFocusIn, true);
				clearDownloadsList();
				document.removeEventListener('keyup', onKeyUp, true);
				document.removeEventListener('pointerdown', outside, true);
				document.removeEventListener('mousedown', outside, true);
				document.removeEventListener('contextmenu', outside, true);
				window.removeEventListener('blur', dismissAllMenus);
				window.removeEventListener('resize', dismissAllMenus);
				window.removeEventListener('message', onRunnerMessage);
				window.removeEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
				window.removeEventListener('storage', syncBookmarks);
				window.removeEventListener('vibeos:bookmarks-changed', syncBookmarks);
				window.removeEventListener('vibeos:apps-changed', refreshInstalled);
				for (const tab of tabs) {
					tab.closed = true;
					tab.request++;
					tab.metadataRequest++;
					if (tab.innerDocument) {
						try {
							tab.innerDocument.removeEventListener('keydown', onShortcut, true);
							tab.innerDocument.removeEventListener('focusin', onWindowFocusIn, true);
							tab.innerDocument.removeEventListener('pointerdown', onFramePointer, true);
							tab.innerDocument.removeEventListener('click', onFrameLinkGesture, true);
							tab.innerDocument.removeEventListener('click', onFrameDownloadClick, true);
							tab.innerDocument.removeEventListener('auxclick', onFrameLinkGesture, true);
							tab.innerDocument.removeEventListener('mousedown', onFrameMiddleDown, true);
						} catch { /* frame already gone */ }
					}
					if (tab.frame) {
						frameOpeners.delete(tab.frame);
						if (tab.frameNavigate) tab.frame.removeEventListener('navigate', tab.frameNavigate);
						const index = tab.owner?.frames.indexOf(tab.frame) ?? -1;
						if (index !== -1) tab.owner?.frames.splice(index, 1);
					}
					clearRunnerTimer(tab);
					tab.runner = null;
					if (tab.frameLoad) tab.iframe.removeEventListener('load', tab.frameLoad);
					if (tab.bridgeLoad) tab.iframe.removeEventListener('load', tab.bridgeLoad);
					if (tab.host) {
						// closing the window closes its tabs; releasing it hands them back
						const host = tab.host;
						tab.unbindHost?.();
						if (!releasing && !hostTabGone.has(tab)) host.close();
						continue;
					}
					tab.iframe.src = 'about:blank';
					tab.iframe.remove();
				}
				tabs.length = 0;
			};
		},
	});
	if(options.maximized && !opened.isMaximized())opened.toggleMaximize();
	return opened;
}

// the host's tabs, each in its window again (the state releaseHostTabs gave), and the window
// of `focus` on top
export function adoptHostWindows(api: DesktopAPI, windows: LaunchOptions[], focus: HostTab | null): void {
	for(const options of windows)launchBrowser(api, undefined, options);
	const owner = [...browserWindows].find((entry) => entry.activeHostTab() === focus);
	if(owner)owner.element.dispatchEvent(new PointerEvent('pointerdown'));
}

// a tab the host opened while the desktop shows: in the browser window on top, as a page's
// new tab opens in its own window
export function adoptHostTab(api: DesktopAPI, tab: HostTab): void {
	const top = [...browserWindows].sort((a, b) => b.z() - a.z())[0];
	if(top)top.adoptTab(tab, true);
	else launchBrowser(api, undefined, {tabs: [tab], active: tab});
}

// every browser window gives its host tabs back to the host and closes, top window last
export function releaseHostTabs(): { windows: HostWindowState[]; focus: HostTab | null } {
	const windows = [...browserWindows].sort((a, b) => a.z() - b.z());
	const focus = windows.at(-1)?.activeHostTab() ?? null;
	return {windows: windows.map((entry) => entry.release()).filter((state) => state.tabs.length), focus};
}

// a browser key the host heard (a key pressed in a page): the window on top runs it
export function runHostKey(key: HostKey): void {
	const top = [...browserWindows].sort((a, b) => b.z() - a.z())[0];
	top?.runKey(key);
}
