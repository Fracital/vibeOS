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
import { defaultStompBookmarks, loadBrowserBookmarks, saveBrowserBookmarks } from './bookmarks';
import type { BrowserBookmark } from './bookmarks';
import { getRelayUrl, resolveRelayUrl } from './relayEndpoints';

interface StompConstructor {
	new (options: {
		serviceworker: ServiceWorkerRegistration;
		transport: { module: string; options: { wisp: string }[] };
		directory: string;
		codec: string;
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
const windowMenus = '.vibe-browser-menu, .vibe-browser-tab-menu, .vibe-browser-install-popover';
const overlayCovers = [
	...[
		'.vo-window', '.vo-application-menu', '.vo-context-menu', '.vo-desktop-popup', '.vo-panel-popup',
		'.vo-desktop-icon-menu', '.vo-desktop-icon-dialog', '.vo-directory-menu-popup', '.vo-session-overlay',
		'.vibe-browser-menu', '.vibe-browser-tab-menu', '.vibe-browser-install-popover',
	].map((selector) => `#vibeos-root ${selector}`),
	// (the taskbar's popup and the window menu are the page body's)
	'body > .vo-docklike-popup', 'body > .vo-window-popup',
].join(', ');

const overlayProperties = ['position', 'left', 'top', 'width', 'height', 'inset', 'transform', 'visibility', 'z-index', 'clip-path'];

// the frame of a host tab that could not be moved: fixed over its panel, shown only where no
// window or menu above it covers the panel (the frame is drawn over the whole desktop)
function overlayFrame(panel: HTMLElement, frame: () => HTMLIFrameElement, win: HTMLElement): () => void {
	let raf = 0;
	let lastLeft = NaN;
	let lastTop = NaN;
	let lastWidth = NaN;
	let lastHeight = NaN;
	let lastZ = NaN;
	let lastShown: boolean | null = null;
	let lastCoverCheck = 0;
	let lastCovered = false;
	const covers = (box: DOMRect, rect: DOMRect): boolean =>
		rect.right > box.left && rect.left < box.right && rect.bottom > box.top && rect.top < box.bottom;
	const update = (now = performance.now()) => {
		raf = requestAnimationFrame(update);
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
			if(moved || now - lastCoverCheck >= 100){
				lastCoverCheck = now;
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
	update();
	return () => {
		cancelAnimationFrame(raf);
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
			transport: { module: `${stompDirectory}epoxy/index.mjs`, options: [{ wisp: await resolveRelayUrl() }] },
			directory: stompDirectory,
			codec: 'xor',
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
	if (!libcurlReadyPromise) {
		libcurlReadyPromise = (async () => {
			await ensureLibcurlScript();
			const lc = getLibcurl();
			if (!lc) throw new Error('libcurl fallback unavailable');
			if (!lc.ready) {
				await lc.load_wasm(assetUrl('/scripts/net/libcurl.wasm'));
			}
			lc.set_websocket(await resolveRelayUrl());
			return lc;
		})().catch((err: unknown) => {
			libcurlReadyPromise = null;
			throw err;
		});
	}
	return libcurlReadyPromise;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function stompFetch(url: string, init: StompFetchInit = {}): Promise<Response> {
	let currentUrl = url;
	let currentInit: StompFetchInit = init;
	for (let hop = 0; hop < 6; hop++) {
		let res: Response;
		try {
			res = await transportFetch(async () => (await getController()).transport, currentUrl, currentInit);
		} catch (primaryErr) {
			if (currentInit.signal?.aborted) throw primaryErr;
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
(globalThis as unknown as { __vibeosWispProxyFetch?: (url: string, init?: RequestInit) => Promise<Response> }).__vibeosWispProxyFetch =
	(url, init) => stompFetch(url, init as StompFetchInit);

// External webview windows share the same Stomp controller and transport as vibeBrowser.
// A direct remote iframe would bypass the proxy and often fail to render at all.
export async function mountProxiedWebview(
	iframe: HTMLIFrameElement,
	url: string,
	isActive: () => boolean,
): Promise<() => void> {
	if(browserHost?.mountWebview){
		const detach = await browserHost.mountWebview(iframe, url);
		if(!isActive())detach();
		return detach;
	}
	const controller = await getController();
	if(!isActive())return () => {};
	const frame = controller.createFrame(iframe);
	const hookFrame = (): void => {
		try {
			if(iframe.contentWindow)installPortalFileInputHooks(iframe.contentWindow);
		} catch {
			// Cross-origin frame cannot be hooked directly.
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

function toolButton(label: string, icon: string): HTMLButtonElement {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'vibe-browser-tool';
	button.title = label;
	button.setAttribute('aria-label', label);
	const image = document.createElement('img');
	image.src = iconUrl(icon);
	image.alt = '';
	image.width = 16;
	image.height = 16;
	button.appendChild(image);
	return button;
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

function browserButton(label: string, icon: string): HTMLButtonElement {
	const button = toolButton(label, icon);
	button.classList.add('vibe-browser-nav');
	return button;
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
			const tabStrip = document.createElement('div');
			tabStrip.className = 'vibe-browser-tabstrip';
			tabStrip.title = 'Drag a tab out to detach it, or drag empty space to move or combine browser windows';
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
			add.title = 'New tab (Ctrl+T)';
			add.setAttribute('aria-label', 'New tab');
			// Reuse the exact window-manager controls, rather than create browser buttons.
			win.controls.dataset.noWindowDrag = 'true';
			tabStrip.append(tabList, add, win.controls);
			const stopDrag = win.bindTitlebar(tabStrip);

			const toolbar = document.createElement('form');
			toolbar.className = 'vibe-browser-toolbar';
			const back = browserButton('Back', 'actions/16/go-previous.png');
			const forward = browserButton('Forward', 'actions/16/go-next.png');
			const reload = browserButton('Reload', 'actions/16/view-refresh.png');
			const omnibox = document.createElement('div');
			omnibox.className = 'vibe-browser-omnibox';
			const address = document.createElement('input');
			address.type = 'text';
			address.className = 'vibe-browser-address';
			address.autocomplete = 'off';
			address.spellcheck = false;
			address.placeholder = 'Search or enter an address';
			address.setAttribute('aria-label', 'Address or search');
			const installAppBtn = document.createElement('button');
			installAppBtn.type = 'button';
			installAppBtn.className = 'vibe-browser-install-btn';
			installAppBtn.hidden = true;
			installAppBtn.setAttribute('aria-haspopup', 'dialog');
			installAppBtn.setAttribute('aria-expanded', 'false');
			installAppBtn.append(createInstallAppIcon());
			const star = document.createElement('button');
			star.type = 'button';
			star.className = 'vibe-browser-star';
			star.textContent = '☆';
			star.title = 'Bookmark this page';
			star.setAttribute('aria-label', 'Bookmark this page');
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
			omnibox.append(address, installAppBtn, star, installPopover);
			const menuWrap = document.createElement('div');
			menuWrap.className = 'vibe-browser-menu-wrap';
			const menuToggle = document.createElement('button');
			menuToggle.type = 'button';
			menuToggle.className = 'vibe-browser-menu-toggle';
			menuToggle.textContent = '⚙';
			menuToggle.title = 'Page and application options';
			menuToggle.setAttribute('aria-label', 'Page and application options');
			menuToggle.setAttribute('aria-haspopup', 'menu');
			menuToggle.setAttribute('aria-expanded', 'false');
			const menu = document.createElement('div');
			menu.className = 'vibe-browser-menu vgtk-theme';
			menu.setAttribute('role', 'menu');
			menu.hidden = true;
			const installStomp = document.createElement('button');
			installStomp.type = 'button';
			installStomp.textContent = 'Install STomp app';
			installStomp.setAttribute('role', 'menuitem');
			const installPwa = document.createElement('button');
			installPwa.type = 'button';
			installPwa.textContent = 'Install PWA';
			installPwa.setAttribute('role', 'menuitem');
			const external = document.createElement('button');
			external.type = 'button';
			external.textContent = 'Open in browser';
			external.setAttribute('role', 'menuitem');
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
			menu.append(installStomp, installPwa, external, installedSection, menuStatus);
			// an embedded desktop's browser has the host's menu, the same one its own view shows;
			// Open in browser is the window's, on the tab strip's context menu
			if(browserHost){
				installStomp.hidden = true;
				installPwa.hidden = true;
				installedSection.hidden = true;
			}
			menuWrap.append(menuToggle, menu);
			toolbar.append(back, forward, reload, omnibox, menuWrap);

			const bookmarksBar = document.createElement('div');
			bookmarksBar.className = 'vibe-browser-bookmarks';
			bookmarksBar.setAttribute('aria-label', 'Bookmarks');
			// Chromium's bookmark bar never scrolls: entries that do not fit
			// whole are hidden and listed by a chevron menu at the right end.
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
			root.append(tabStrip, toolbar, bookmarksBar, display);
			const tabMenu = document.createElement('div');
			tabMenu.className = 'vibe-browser-tab-menu vgtk-theme';
			tabMenu.setAttribute('role', 'menu');
			tabMenu.setAttribute('aria-label', 'Tab options');
			tabMenu.hidden = true;
			root.append(tabMenu, bookmarkMenu);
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
			const recentlyClosed: Array<{url: string | null; title: string; icon: string}> = [];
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
			};
			let draggedBookmark: string | null = null;
			const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
			const syncTabOrder = () => {
				const positions = chromeTabs.tabEls;
				tabs.sort((a, b) => positions.indexOf(a.button) - positions.indexOf(b.button));
			};
			const moveTab = (moving: BrowserTab, destination: number): boolean => {
				const oldIndex = tabs.indexOf(moving);
				const targetIndex = Math.max(0, Math.min(tabs.length - 1, destination));
				if(oldIndex < 0 || targetIndex === oldIndex || moving.closed)return false;
				chromeTabs.animateTabMove(moving.button, oldIndex, targetIndex);
				return true;
			};
			tabList.addEventListener('tabReorder', syncTabOrder);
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
				bookmarkMenu.hidden = false;
				bookmarkOverflow.setAttribute('aria-expanded', 'true');
				bookmarkOverflow.classList.add('vibe-browser-bookmarks-overflow-open');
				const bounds = root.getBoundingClientRect();
				const anchor = bookmarkOverflow.getBoundingClientRect();
				const top = anchor.bottom - bounds.top;
				bookmarkMenu.style.maxHeight = `${Math.max(60, bounds.height - top - 4)}px`;
				const width = bookmarkMenu.getBoundingClientRect().width;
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
			const updateActive = (force = false) => {
				if (closed || !active) return;
				const current = activeUrl();
				if (force || document.activeElement !== address) address.value = current ?? '';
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
				reload.disabled = !current || !(active.frame || active.runner || host || !active.errorPage.hidden);
				star.disabled = !current;
				const saved = !!current && bookmarks.some(item => item.url === current);
				star.textContent = saved ? '★' : '☆';
				star.title = saved ? 'Remove bookmark' : 'Bookmark this page';
				star.setAttribute('aria-label', star.title);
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
						if (!fallbackTitle || fallbackTitle === 'New Tab') {
							try { fallbackTitle = new URL(current).hostname.replace(/^www\./i, ''); } catch { fallbackTitle = current; }
						}
						const label = `Install ${fallbackTitle} as app`;
						installAppBtn.title = label;
						installAppBtn.setAttribute('aria-label', label);
						installAppBtn.setAttribute('aria-haspopup', 'dialog');
						installPwa.textContent = 'Install PWA';
					}
				}
				win.setTitle(active.title === 'New Tab' ? 'New Tab - vibeBrowser' : active.title + ' - vibeBrowser');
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
				if (current) {
					if (current !== tab.url) tab.metadataRequest++;
					tab.url = current;
					tab.home.hidden = true;
					tab.iframe.hidden = false;
				}
				if (tab.frame.title) tab.title = tab.frame.title.slice(0, 160);
				updateTab(tab);
				if (inspect) void refreshMetadata(tab);
			};
			const onFrameLinkGesture = (event: MouseEvent): void => {
				if(event.button !== 1 && !event.ctrlKey && !event.metaKey && !event.shiftKey)return;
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
					if(!['http:', 'https:'].includes(destination.protocol))return;
					if(openGesture(event, destination.href))event.stopImmediatePropagation();
				}catch {
					// Invalid links retain the proxied page's default behavior.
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
						tab.innerDocument.removeEventListener('pointerdown', onFramePointer, true);
						tab.innerDocument.removeEventListener('click', onFrameLinkGesture, true);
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
				doc.addEventListener('pointerdown', onFramePointer, true);
				doc.addEventListener('click', onFrameLinkGesture, true);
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
					case 'openTab': {
						if (typeof data.url === 'string' && data.url) {
							createTab(data.url, data.foreground !== false);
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
					recentlyClosed.unshift({url: lastUrl && /^https?:\/\//i.test(lastUrl) ? lastUrl : null, title: tab.title, icon: tab.favicon});
					recentlyClosed.splice(8);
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
						const from = chromeTabs.tabEls.indexOf(duplicate.button);
						const after = tabs.indexOf(tab) + 1;
						if(from !== after)chromeTabs.animateTabMove(duplicate.button, from, after);
					}),
					separator,
					entry('Close', () => closeTab(tab)),
					entry('Close Other Tabs', () => {
						for(const other of [...tabs])if(other !== tab && !other.closed)closeTab(other);
						switchTab(tab);
					}, tabs.length <= 1),
					entry('Reopen Closed Tab', () => {
						const last = recentlyClosed.shift();
						if(last)createTab(last.url || undefined);
					}, recentlyClosed.length === 0),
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
			const renderHome = async (tab: BrowserTab) => {
				const page = document.createElement('div');
				page.className = 'vibe-browser-newtab-page';
				const header = document.createElement('header');
				header.className = 'vibe-browser-apps-header';
				const heading = document.createElement('h1');
				heading.textContent = 'Apps';
				const subtitle = document.createElement('p');
				subtitle.textContent = 'Your apps and STomp shortcuts';
				header.append(heading, subtitle);
				const grid = document.createElement('div');
				grid.className = 'vibe-browser-app-grid';
				grid.setAttribute('role', 'group');
				grid.setAttribute('aria-label', 'Installed apps and web shortcuts');
				const builtinUrls = new Set(defaultStompBookmarks.map((bookmark) => bookmark.url));
				const shortcuts = [
					...defaultStompBookmarks,
					...bookmarks.filter((bookmark) => !builtinUrls.has(bookmark.url)),
				];
				for(const bookmark of shortcuts){
					const link = makeEntry(bookmark.title, bookmarkIcon(bookmark), () => void navigate(tab, bookmark.url), bookmark.url);
					link.className = 'vibe-browser-app-tile';
					link.title = bookmark.description || bookmark.url;
					grid.append(link);
				}
				const footer = document.createElement('footer');
				footer.className = 'vibe-browser-apps-footer';
				const pageDot = document.createElement('span');
				pageDot.className = 'vibe-browser-apps-page-dot';
				pageDot.setAttribute('aria-label', 'Apps page');
				const pageName = document.createElement('span');
				pageName.textContent = 'Apps';
				footer.append(pageDot, pageName);
				page.append(header, grid, footer);
				tab.home.replaceChildren(page);
				try {
					const entries = await installedSites();
					if(closed || tab.closed || tab.url)return;
					for(const entry of entries){
						const destination = resolveAddress(entry.startUrl || entry.url);
						if(!destination)continue;
						const linkIcon = siteIcon(entry.icon, destination);
						const tile = makeEntry(entry.title, linkIcon, () => void navigate(tab, destination), destination);
						tile.className = 'vibe-browser-app-tile';
						tile.title = entry.description || destination;
						grid.append(tile);
					}
				} catch {
					const message = document.createElement('p');
					message.className = 'vibe-browser-app-empty';
					message.textContent = 'Installed apps are temporarily unavailable.';
					grid.append(message);
				}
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
				chromeTabs.addTab({id: String(id), title: 'New Tab', favicon: browserFallbackIcon()}, {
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
				panel.style.contain = 'strict';
				panel.hidden = true;
				button.setAttribute('aria-controls', panel.id);
				const iframe = document.createElement('iframe');
				iframe.className = 'vibe-browser-frame';
				iframe.title = 'Browser tab';
				iframe.referrerPolicy = 'no-referrer';
				iframe.style.contain = 'strict';
				iframe.hidden = true;
				const home = document.createElement('div');
				home.className = 'vibe-browser-home';
				const errorPage = browserErrorPage(null, '');
				errorPage.hidden = true;
				panel.append(iframe, home, errorPage);
				const tab: BrowserTab = {
					id, button, label, icon, close, panel, iframe, home, errorPage,
					frame: null, owner: null, runner: null, connection: null, frameNavigate: null, frameLoad: null, bridgeLoad: null,
					innerDocument: null, url: null, title: 'New Tab',
					favicon: browserFallbackIcon(), request: 0, metadataRequest: 0, lastMetadataUrl: null, metadataTimer: 0, closed: false,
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
				button.addEventListener('mousedown', (event) => {
					if(event.button === 1)event.preventDefault();
				});
				button.addEventListener('auxclick', (event) => {
					if(event.button !== 1)return;
					event.preventDefault();
					event.stopPropagation();
					closeTab(tab);
				});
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
			const onShortcut = (event: KeyboardEvent) => {
				if (closed || !win.element.classList.contains('vo-active'))return;
				if (event.currentTarget === document && document.activeElement !== document.body && !win.element.contains(document.activeElement)) return;
				const key = event.key.toLowerCase();
				const ctrl = event.ctrlKey || event.metaKey;
				const handled = () => {
					event.preventDefault();
					event.stopPropagation();
				};
				if(key === 'escape' && !ctrl && !event.altKey){
						if(!installPopover.hidden){handled();dismissInstallPopover(true);}
						else if(!bookmarkMenu.hidden){handled();dismissBookmarkMenu();bookmarkOverflow.focus();}
						else if(!tabMenu.hidden){handled();dismissTabMenu();}
						else if(!menu.hidden){handled();updateMenu(false);}
					return;
				}
				if(key === 'f5' && !ctrl){handled();void command('reload');return;}
				if(event.altKey && !ctrl){
					if(key === 'd'){handled();address.focus();address.select();}
					else if(key === 'arrowleft'){handled();void command('back');}
					else if(key === 'arrowright'){handled();void command('forward');}
					return;
				}
				if(!ctrl || event.altKey)return;
				if(key === 't' && event.shiftKey){
					handled();
					const last = recentlyClosed.shift();
						if(last)createTab(last.url || undefined);
				}else if(key === 't'){
					handled();
					createTab();
				}else if(key === 'n' && !event.shiftKey){
					handled();
					api.openBrowser();
				}else if(key === 'w' && active){
					handled();
					closeTab(active);
				}else if(key === 'tab' && active && tabs.length > 1){
					handled();
					syncTabOrder();
					const index = tabs.indexOf(active);
					switchTab(tabs[(index + tabs.length + (event.shiftKey ? -1 : 1)) % tabs.length]);
				}else if(event.shiftKey && (key === 'pageup' || key === 'pagedown') && active){
					handled();
					syncTabOrder();
					moveTab(active, tabs.indexOf(active) + (key === 'pageup' ? -1 : 1));
				}else if(key >= '1' && key <= '9' && !event.shiftKey){
					handled();
					syncTabOrder();
					const index = key === '9' ? tabs.length - 1 : Math.min(tabs.length - 1, Number(key) - 1);
					if(tabs[index])switchTab(tabs[index]);
				}else if(key === 'l' || key === 'k'){
					handled();
					address.focus();
					if(key === 'l')address.select();
					else address.value = '';
				}else if(key === 'r'){
					handled();
					void command('reload');
				}else if(key === 'd' && activeUrl()){
					handled();
					star.click();
				}else if(key === 'b' && event.shiftKey){
					handled();
					bookmarksBar.hidden = !bookmarksBar.hidden;
				}else if(['+', '=', '-', '_', '0'].includes(key)){
					handled();
					pageZoom = key === '0' ? 1 : Math.min(2, Math.max(0.5, Math.round((pageZoom + (key === '-' || key === '_' ? -0.1 : 0.1)) * 10) / 10));
					applyPageZoom();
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
			reload.addEventListener('click', () => void command('reload'));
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
				if (installPopover.hidden && bookmarkMenu.hidden && tabMenu.hidden && menu.hidden) return;
				const target = event.target as Node;
				if(!installPopover.hidden && !installPopover.contains(target) && !installAppBtn.contains(target))dismissInstallPopover();
				if(!bookmarkMenu.hidden && !bookmarkMenu.contains(target) && !bookmarkOverflow.contains(target))dismissBookmarkMenu();
				if(!tabMenu.hidden && !tabMenu.contains(target))dismissTabMenu();
				if (!menuWrap.contains(target)) updateMenu(false);
			};
			const dismissAllMenus = () => {
				dismissInstallPopover();
				dismissBookmarkMenu();
				dismissTabMenu();
				updateMenu(false);
			};
			const onGlobalDismiss = (event: Event) => {
				const source = (event as CustomEvent<{ source?: unknown }>).detail?.source;
				if (!tabMenu.hidden && source !== tabMenu) dismissTabMenu();
				if (!bookmarkMenu.hidden && source !== bookmarkMenu) dismissBookmarkMenu();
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
						const last = recentlyClosed.shift();
						if (last) createTab(last.url || undefined);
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
					const at = insertion === -1 ? tabs.length : insertion;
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
							tab.innerDocument.removeEventListener('pointerdown', onFramePointer, true);
							tab.innerDocument.removeEventListener('click', onFrameLinkGesture, true);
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
