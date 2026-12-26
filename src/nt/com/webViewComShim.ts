// In-process COM shims for WebBrowser / MSHTML / CoreWebView2 / Supermium BrowserWindow.
// Routes Win32 guest browser controls (mshtml.dll, shdocvw.dll, ieframe.dll, WebView2Loader.dll)
// directly to a Stomp-proxied host iframe bridge with zero x86 HTML/JS interpretation.

import type { GuestMemory } from '../x86hle/memory';
import { E_NOINTERFACE, S_OK, type InprocServerActivator } from './inprocServer';
import { V8Js2WasmRuntime } from './v8Js2WasmShim';

export const CLSID_WEBBROWSER = '{8856F961-340A-11D0-A96B-00C04FD705A2}';
export const CLSID_HTMLDOCUMENT = '{25336920-03F9-11CF-8FD0-00AA00686F13}';
export const CLSID_COREWEBVIEW2_ENV = '{B96D755E-0319-4E92-A296-23436F46A1FC}';
export const CLSID_SUPERMIUM_BROWSER_WINDOW = '{76696265-5375-7065-726D-69756D57696E}';

export const IID_IUNKNOWN = '{00000000-0000-0000-C000-000000000046}';
export const IID_IDISPATCH = '{00020400-0000-0000-C000-000000000046}';
export const IID_IWEBBROWSER2 = '{D30C1661-CDAF-11D0-8A3E-00C04FC9E26E}';
export const IID_IHTMLDOCUMENT2 = '{332C4425-26CB-11D0-B483-00C04FD90119}';
export const IID_IHTMLWINDOW2 = '{332C4427-26CB-11D0-B483-00C04FD90119}';
export const IID_ICOREWEBVIEW2 = '{76ECEACB-0462-4D94-AC83-423A6793775E}';
export const IID_ISUPERMIUM_WINDOW = '{76696265-5375-7065-726D-69756D496E74}';

export const WEBVIEW_COM_DLLS = ['mshtml.dll', 'shdocvw.dll', 'ieframe.dll', 'WebView2Loader.dll'] as const;

export interface ComClientRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export const ROBLOX_BASE_URL = 'https://roblox.int.eli.gift';
export const ROBLOX_STOMP_ORIGIN = 'https://stomp.fracit.al';

export const ROBLOX_STUDIO_EMBED_PATHS = Object.freeze({
	welcome: '/ide/welcome',
	publish: '/ide/publish',
	toolbox: '/ide/ClientToolbox.aspx',
	login: '/login',
	oauth: '/oauth/authorize',
});

export type RobloxStudioEmbedSurface = keyof typeof ROBLOX_STUDIO_EMBED_PATHS;

export interface WebViewCookieForwardConfig {
	cookieOrigin?: string;
	cookies?: string;
	stompOrigin?: string;
}

export interface WebViewComHostBridge {
	onCreate?(viewId: number, kind: 'webbrowser2' | 'webview2' | 'supermium', hwnd: number, rect: ComClientRect): void;
	onNavigate?(viewId: number, targetUrl: string, proxiedUrl: string, options?: WebViewCookieForwardConfig): void;
	onNavigateToString?(viewId: number, html: string): void;
	onResize?(viewId: number, rect: ComClientRect, visible: boolean): void;
	onExecuteScript?(viewId: number, script: string): Promise<string> | string;
	onPostWebMessage?(viewId: number, json: string): void;
	onClose?(viewId: number): void;
}

export function resolveRobloxStudioWebUrl(
	pathOrUrl: string | RobloxStudioEmbedSurface,
	baseUrl = ROBLOX_BASE_URL,
): string {
	const mapped =
		Object.prototype.hasOwnProperty.call(ROBLOX_STUDIO_EMBED_PATHS, pathOrUrl)
			? ROBLOX_STUDIO_EMBED_PATHS[pathOrUrl as RobloxStudioEmbedSurface]
			: pathOrUrl;
	const trimmed = String(mapped || '').trim();
	if (!trimmed) return `${baseUrl.replace(/\/+$/, '')}${ROBLOX_STUDIO_EMBED_PATHS.welcome}`;
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	const base = baseUrl.replace(/\/+$/, '');
	return trimmed.startsWith('/') ? `${base}${trimmed}` : `${base}/${trimmed}`;
}

export function isRobloxOriginUrl(rawUrl: string, baseUrl = ROBLOX_BASE_URL): boolean {
	try {
		const target = new URL(rawUrl, baseUrl);
		const base = new URL(baseUrl);
		return (
			target.origin === base.origin ||
			/(^|\.)roblox\.int\.eli\.gift$/i.test(target.hostname) ||
			/(^|\.)roblox\.in\.net$/i.test(target.hostname) ||
			/(^|\.)roblox\.fracit\.al$/i.test(target.hostname)
		);
	} catch {
		return false;
	}
}

// Canonicalizes a guest URL and encodes remote http/https origins into the vendored
// Stomp proxy route (/scripts/stomp/) matching src/dom/browser.ts.
export function encodeStompProxyUrl(rawUrl: string, stompDirectory = '/scripts/stomp/'): string {
	const trimmed = rawUrl.trim();
	if (!trimmed || /^about:/i.test(trimmed)) return 'about:blank';
	if (/^(data:|blob:|javascript:)/i.test(trimmed)) return trimmed;
	let normalized = trimmed;
	if (!/^[a-z][a-z0-9+.-]*:/i.test(normalized)) {
		normalized = `https://${normalized}`;
	}
	if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(normalized)) {
		return normalized;
	}
	const dir = stompDirectory.endsWith('/') ? stompDirectory : `${stompDirectory}/`;
	return `${dir}process/${encodeURIComponent(normalized)}`;
}

export class HtmlWindow2Shim {
	private readonly doc: HtmlDocument2Shim;
	private readonly jsRuntime: V8Js2WasmRuntime;
	private readonly isolateId: number;
	private readonly contextId: number;

	constructor(doc: HtmlDocument2Shim, jsRuntime: V8Js2WasmRuntime) {
		this.doc = doc;
		this.jsRuntime = jsRuntime;
		this.isolateId = jsRuntime.createIsolate();
		this.contextId = jsRuntime.createContext(this.isolateId, {
			document: {
				get title() {
					return doc.getTitle();
				},
				set title(v: string) {
					doc.setTitle(String(v));
				},
				get URL() {
					return doc.getURL();
				},
				write: (html: string) => doc.write(String(html)),
			},
		});
	}

	execScript(code: string, _language = 'JScript'): unknown {
		const res = this.jsRuntime.evalJScript(this.contextId, code);
		if (!res.ok) throw new Error(res.error ?? 'execScript failed');
		return res.value;
	}

	navigate(url: string): number {
		return this.doc.owner.navigate(url);
	}

	dispose(): void {
		this.jsRuntime.disposeIsolate(this.isolateId);
	}
}

export class HtmlDocument2Shim {
	readonly owner: WebBrowser2Shim;
	private title = '';
	private html = '';
	private readonly parentWindow: HtmlWindow2Shim;

	constructor(owner: WebBrowser2Shim, jsRuntime: V8Js2WasmRuntime) {
		this.owner = owner;
		this.parentWindow = new HtmlWindow2Shim(this, jsRuntime);
	}

	getTitle(): string {
		return this.title;
	}

	setTitle(title: string): void {
		this.title = title;
	}

	getURL(): string {
		return this.owner.getLocationURL();
	}

	getHtml(): string {
		return this.html;
	}

	write(chunk: string): number {
		this.html += chunk;
		this.owner.pushDocumentHtml(this.html);
		return S_OK;
	}

	getParentWindow(): HtmlWindow2Shim {
		return this.parentWindow;
	}

	dispose(): void {
		this.parentWindow.dispose();
	}
}

export class WebBrowser2Shim {
	readonly viewId: number;
	readonly objPtr: number;
	hwnd: number;
	private readonly bridge: WebViewComHostBridge | null;
	private readonly doc: HtmlDocument2Shim;
	private readonly history: string[] = [];
	private historyIndex = -1;
	private currentProxiedUrl = 'about:blank';
	private rect: ComClientRect = { x: 0, y: 0, width: 640, height: 480 };
	private visible = true;
	private closed = false;

	constructor(
		viewId: number,
		objPtr: number,
		hwnd: number,
		bridge: WebViewComHostBridge | null,
		jsRuntime: V8Js2WasmRuntime,
	) {
		this.viewId = viewId;
		this.objPtr = objPtr;
		this.hwnd = hwnd;
		this.bridge = bridge;
		this.doc = new HtmlDocument2Shim(this, jsRuntime);
		this.bridge?.onCreate?.(this.viewId, 'webbrowser2', this.hwnd, { ...this.rect });
	}

	navigate(url: string): number {
		if (this.closed) return E_NOINTERFACE;
		const proxied = encodeStompProxyUrl(url);
		this.history.splice(this.historyIndex + 1);
		this.history.push(url);
		this.historyIndex = this.history.length - 1;
		this.currentProxiedUrl = proxied;
		this.bridge?.onNavigate?.(this.viewId, url, proxied);
		return S_OK;
	}

	navigate2(url: string): number {
		return this.navigate(url);
	}

	goBack(): number {
		if (this.historyIndex <= 0) return S_OK;
		this.historyIndex--;
		const url = this.history[this.historyIndex];
		this.currentProxiedUrl = encodeStompProxyUrl(url);
		this.bridge?.onNavigate?.(this.viewId, url, this.currentProxiedUrl);
		return S_OK;
	}

	goForward(): number {
		if (this.historyIndex + 1 >= this.history.length) return S_OK;
		this.historyIndex++;
		const url = this.history[this.historyIndex];
		this.currentProxiedUrl = encodeStompProxyUrl(url);
		this.bridge?.onNavigate?.(this.viewId, url, this.currentProxiedUrl);
		return S_OK;
	}

	refresh(): number {
		const url = this.getLocationURL();
		if (url) {
			this.bridge?.onNavigate?.(this.viewId, url, this.currentProxiedUrl);
		}
		return S_OK;
	}

	getLocationURL(): string {
		return this.historyIndex >= 0 ? this.history[this.historyIndex] : 'about:blank';
	}

	getProxiedURL(): string {
		return this.currentProxiedUrl;
	}

	getDocument(): HtmlDocument2Shim {
		return this.doc;
	}

	setClientRect(rect: ComClientRect): void {
		this.rect = { ...rect };
		this.bridge?.onResize?.(this.viewId, { ...this.rect }, this.visible);
	}

	getClientRect(): ComClientRect {
		return { ...this.rect };
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.bridge?.onResize?.(this.viewId, { ...this.rect }, this.visible);
	}

	getVisible(): boolean {
		return this.visible;
	}

	pushDocumentHtml(html: string): void {
		this.bridge?.onNavigateToString?.(this.viewId, html);
	}

	quit(): number {
		if (!this.closed) {
			this.closed = true;
			this.doc.dispose();
			this.bridge?.onClose?.(this.viewId);
		}
		return S_OK;
	}
}

export class CoreWebView2Shim {
	readonly viewId: number;
	readonly objPtr: number;
	readonly hwnd: number;
	private readonly bridge: WebViewComHostBridge | null;
	private readonly jsRuntime: V8Js2WasmRuntime;
	private readonly isolateId: number;
	private readonly contextId: number;
	private readonly messageListeners: Array<(json: string) => void> = [];
	private readonly postedMessages: string[] = [];
	private currentUrl = 'about:blank';
	private currentProxiedUrl = 'about:blank';
	private rect: ComClientRect = { x: 0, y: 0, width: 800, height: 600 };
	private closed = false;

	constructor(
		viewId: number,
		objPtr: number,
		hwnd: number,
		bridge: WebViewComHostBridge | null,
		jsRuntime: V8Js2WasmRuntime,
	) {
		this.viewId = viewId;
		this.objPtr = objPtr;
		this.hwnd = hwnd;
		this.bridge = bridge;
		this.jsRuntime = jsRuntime;
		this.isolateId = jsRuntime.createIsolate();
		this.contextId = jsRuntime.createContext(this.isolateId, {
			chrome: {
				webview: {
					postMessage: (msg: unknown) => {
						const json = typeof msg === 'string' ? msg : JSON.stringify(msg);
						this.dispatchHostWebMessage(json);
					},
				},
			},
		});
		this.bridge?.onCreate?.(this.viewId, 'webview2', this.hwnd, { ...this.rect });
	}

	navigate(url: string): number {
		if (this.closed) return E_NOINTERFACE;
		this.currentUrl = url;
		this.currentProxiedUrl = encodeStompProxyUrl(url);
		this.bridge?.onNavigate?.(this.viewId, url, this.currentProxiedUrl);
		return S_OK;
	}

	navigateToString(html: string): number {
		if (this.closed) return E_NOINTERFACE;
		this.currentUrl = 'about:srcdoc';
		this.currentProxiedUrl = 'about:srcdoc';
		this.bridge?.onNavigateToString?.(this.viewId, html);
		return S_OK;
	}

	async executeScript(script: string): Promise<string> {
		if (this.bridge?.onExecuteScript) {
			return String(await this.bridge.onExecuteScript(this.viewId, script));
		}
		const res = this.jsRuntime.evalJScript(this.contextId, script);
		if (!res.ok) throw new Error(res.error ?? 'ExecuteScript failed');
		return JSON.stringify(res.value ?? null);
	}

	postWebMessageAsJson(json: string): number {
		if (this.closed) return E_NOINTERFACE;
		this.postedMessages.push(json);
		this.bridge?.onPostWebMessage?.(this.viewId, json);
		return S_OK;
	}

	addWebMessageReceivedListener(listener: (json: string) => void): () => void {
		this.messageListeners.push(listener);
		return () => {
			const idx = this.messageListeners.indexOf(listener);
			if (idx !== -1) this.messageListeners.splice(idx, 1);
		};
	}

	dispatchHostWebMessage(json: string): void {
		for (const listener of this.messageListeners) {
			listener(json);
		}
	}

	getPostedMessages(): readonly string[] {
		return this.postedMessages;
	}

	getSource(): string {
		return this.currentUrl;
	}

	getProxiedSource(): string {
		return this.currentProxiedUrl;
	}

	setBounds(rect: ComClientRect): void {
		this.rect = { ...rect };
		this.bridge?.onResize?.(this.viewId, { ...this.rect }, true);
	}

	close(): void {
		if (!this.closed) {
			this.closed = true;
			this.jsRuntime.disposeIsolate(this.isolateId);
			this.bridge?.onClose?.(this.viewId);
		}
	}
}

export class SupermiumBrowserWindowShim {
	readonly viewId: number;
	readonly objPtr: number;
	readonly hwnd: number;
	private readonly bridge: WebViewComHostBridge | null;
	private readonly ipcListeners = new Map<string, Array<(payload: unknown) => void>>();
	private currentUrl = 'about:blank';
	private currentProxiedUrl = 'about:blank';
	private rect: ComClientRect = { x: 0, y: 0, width: 1024, height: 700 };
	private closed = false;

	constructor(viewId: number, objPtr: number, hwnd: number, bridge: WebViewComHostBridge | null) {
		this.viewId = viewId;
		this.objPtr = objPtr;
		this.hwnd = hwnd;
		this.bridge = bridge;
		this.bridge?.onCreate?.(this.viewId, 'supermium', this.hwnd, { ...this.rect });
	}

	loadURL(url: string): number {
		if (this.closed) return E_NOINTERFACE;
		this.currentUrl = url;
		this.currentProxiedUrl = encodeStompProxyUrl(url);
		this.bridge?.onNavigate?.(this.viewId, url, this.currentProxiedUrl);
		return S_OK;
	}

	loadHTML(html: string): number {
		if (this.closed) return E_NOINTERFACE;
		this.currentUrl = 'about:srcdoc';
		this.currentProxiedUrl = 'about:srcdoc';
		this.bridge?.onNavigateToString?.(this.viewId, html);
		return S_OK;
	}

	setBounds(rect: ComClientRect): void {
		this.rect = { ...rect };
		this.bridge?.onResize?.(this.viewId, { ...this.rect }, true);
	}

	sendIpc(channel: string, payload: unknown): void {
		const msg = JSON.stringify({ channel, payload });
		this.bridge?.onPostWebMessage?.(this.viewId, msg);
		const list = this.ipcListeners.get(channel);
		if (list) {
			for (const fn of list) fn(payload);
		}
	}

	onIpc(channel: string, listener: (payload: unknown) => void): () => void {
		let list = this.ipcListeners.get(channel);
		if (!list) {
			list = [];
			this.ipcListeners.set(channel, list);
		}
		list.push(listener);
		return () => {
			const idx = list!.indexOf(listener);
			if (idx !== -1) list!.splice(idx, 1);
		};
	}

	getURL(): string {
		return this.currentUrl;
	}

	getProxiedURL(): string {
		return this.currentProxiedUrl;
	}

	close(): void {
		if (!this.closed) {
			this.closed = true;
			this.bridge?.onClose?.(this.viewId);
		}
	}
}

export class WebViewComRegistry {
	private nextViewId = 1;
	private readonly bridge: WebViewComHostBridge | null;
	private readonly jsRuntime: V8Js2WasmRuntime;
	private readonly browsers = new Map<number, WebBrowser2Shim>();
	private readonly webViews = new Map<number, CoreWebView2Shim>();
	private readonly supermiumWindows = new Map<number, SupermiumBrowserWindowShim>();

	constructor(bridge: WebViewComHostBridge | null = null, jsRuntime?: V8Js2WasmRuntime) {
		this.bridge = bridge;
		this.jsRuntime = jsRuntime ?? new V8Js2WasmRuntime();
	}

	private allocGuestComObject(mem: GuestMemory, tag: number): number {
		const ptr = mem.heapAlloc(16, true);
		if (ptr !== 0) {
			// Minimal COM object layout: [vtablePtr=ptr+8, refCount=1, tag, 0]
			mem.writeU32(ptr, (ptr + 8) >>> 0);
			mem.writeU32(ptr + 4, 1);
			mem.writeU32(ptr + 8, tag >>> 0);
		}
		return ptr >>> 0;
	}

	createWebBrowser2(mem: GuestMemory, hwnd = 0): WebBrowser2Shim {
		const viewId = this.nextViewId++;
		const objPtr = this.allocGuestComObject(mem, 0x5742_3200 | (viewId & 0xff));
		const shim = new WebBrowser2Shim(viewId, objPtr, hwnd, this.bridge, this.jsRuntime);
		this.browsers.set(objPtr, shim);
		return shim;
	}

	createCoreWebView2Environment(mem: GuestMemory, hwnd = 0): CoreWebView2Shim {
		const viewId = this.nextViewId++;
		const objPtr = this.allocGuestComObject(mem, 0x5756_3200 | (viewId & 0xff));
		const shim = new CoreWebView2Shim(viewId, objPtr, hwnd, this.bridge, this.jsRuntime);
		this.webViews.set(objPtr, shim);
		return shim;
	}

	createSupermiumWindow(mem: GuestMemory, hwnd = 0): SupermiumBrowserWindowShim {
		const viewId = this.nextViewId++;
		const objPtr = this.allocGuestComObject(mem, 0x5350_4d00 | (viewId & 0xff));
		const shim = new SupermiumBrowserWindowShim(viewId, objPtr, hwnd, this.bridge);
		this.supermiumWindows.set(objPtr, shim);
		return shim;
	}

	getWebBrowser2(objPtr: number): WebBrowser2Shim | undefined {
		return this.browsers.get(objPtr >>> 0);
	}

	getCoreWebView2(objPtr: number): CoreWebView2Shim | undefined {
		return this.webViews.get(objPtr >>> 0);
	}

	getSupermiumWindow(objPtr: number): SupermiumBrowserWindowShim | undefined {
		return this.supermiumWindows.get(objPtr >>> 0);
	}

	disposeAll(): void {
		for (const b of this.browsers.values()) b.quit();
		for (const w of this.webViews.values()) w.close();
		for (const s of this.supermiumWindows.values()) s.close();
		this.browsers.clear();
		this.webViews.clear();
		this.supermiumWindows.clear();
	}
}

export function registerWebViewComShims(
	activator: InprocServerActivator,
	bridge: WebViewComHostBridge | null = null,
	jsRuntime?: V8Js2WasmRuntime,
): WebViewComRegistry {
	const registry = new WebViewComRegistry(bridge, jsRuntime);

	activator.registerShim(CLSID_WEBBROWSER, (_clsid, riid, _outer, mem) => {
		if (
			riid &&
			riid !== IID_IUNKNOWN &&
			riid !== IID_IDISPATCH &&
			riid !== IID_IWEBBROWSER2 &&
			riid !== IID_IHTMLDOCUMENT2 &&
			riid !== IID_IHTMLWINDOW2
		) {
			return { objPtr: 0, hr: E_NOINTERFACE };
		}
		const browser = registry.createWebBrowser2(mem);
		return { objPtr: browser.objPtr, hr: browser.objPtr !== 0 ? S_OK : E_NOINTERFACE };
	});

	activator.registerShim(CLSID_HTMLDOCUMENT, (_clsid, riid, _outer, mem) => {
		if (riid && riid !== IID_IUNKNOWN && riid !== IID_IDISPATCH && riid !== IID_IHTMLDOCUMENT2) {
			return { objPtr: 0, hr: E_NOINTERFACE };
		}
		const browser = registry.createWebBrowser2(mem);
		return { objPtr: browser.objPtr, hr: browser.objPtr !== 0 ? S_OK : E_NOINTERFACE };
	});

	activator.registerShim(CLSID_COREWEBVIEW2_ENV, (_clsid, riid, _outer, mem) => {
		if (riid && riid !== IID_IUNKNOWN && riid !== IID_ICOREWEBVIEW2) {
			return { objPtr: 0, hr: E_NOINTERFACE };
		}
		const wv = registry.createCoreWebView2Environment(mem);
		return { objPtr: wv.objPtr, hr: wv.objPtr !== 0 ? S_OK : E_NOINTERFACE };
	});

	activator.registerShim(CLSID_SUPERMIUM_BROWSER_WINDOW, (_clsid, riid, _outer, mem) => {
		if (riid && riid !== IID_IUNKNOWN && riid !== IID_ISUPERMIUM_WINDOW) {
			return { objPtr: 0, hr: E_NOINTERFACE };
		}
		const sw = registry.createSupermiumWindow(mem);
		return { objPtr: sw.objPtr, hr: sw.objPtr !== 0 ? S_OK : E_NOINTERFACE };
	});

	return registry;
}
