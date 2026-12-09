// Universal Stomp-backed <webview> custom element and embedded preview iframe bridge
// for Electron coding IDEs (VS Code, Cursor, Antigravity, OpenCode, Claude).
// Routes external http(s):// navigations through /proxy-runner.html (Stomp + Wisp)
// so X-Frame-Options, CSP frame-ancestors, and CORS do not block embedded browsers,
// and exposes window.__vibeosWebviewAgent for programmatic agentic control.

const PROXY_RUNNER_CHANNEL = 'vibeos-proxy-runner';
const PROXY_RUNNER_PATH = '/proxy-runner.html';
const DEFAULT_WISP_RELAY = 'wss://holywisp.fracit.al/';

const INTERNAL_HOST_EXACT = new Set([
	'localhost',
	'127.0.0.1',
	'::1',
	'[::1]',
	'0.0.0.0',
	'vibeos.fracit.al',
	'vibeos.yeetahyeetah.workers.dev',
	'puter.com',
	'puter.site',
]);

const INTERNAL_HOST_SUFFIXES = [
	'.vibeos.fracit.al',
	'.yeetahyeetah.workers.dev',
	'.puter.com',
	'.puter.site',
];

const INTERNAL_PATH_PREFIXES = [
	'/proxy-runner',
	'/scripts/stomp/',
	'/electron-apps/',
];

export interface WebviewAgentTarget {
	readonly id: string;
	readonly tagName: string;
	navigate(url: string): Promise<void>;
	evalJs(code: string): Promise<unknown>;
	getDomText(): Promise<string>;
	click(selector: string): Promise<boolean>;
	type(selector: string, text: string): Promise<boolean>;
	getUrl(): string;
	getTitle(): string;
	isLoading(): boolean;
}

export interface VibeosWebviewAgentApi {
	list(): Array<{ id: string; tagName: string; url: string; title: string; loading: boolean }>;
	getActive(): WebviewAgentTarget | null;
	navigate(url: string, targetId?: string): Promise<void>;
	evalJs(code: string, targetId?: string): Promise<unknown>;
	getDomText(targetId?: string): Promise<string>;
	click(selector: string, targetId?: string): Promise<boolean>;
	type(selector: string, text: string, targetId?: string): Promise<boolean>;
	getUrl(targetId?: string): string;
	getTitle(targetId?: string): string;
}

export interface ElectronWebviewElement extends HTMLElement {
	src: string;
	useragent: string;
	loadURL(url: string, options?: unknown): Promise<void>;
	reload(): void;
	reloadIgnoringCache(): void;
	stop(): void;
	goBack(): void;
	goForward(): void;
	canGoBack(): boolean;
	canGoForward(): boolean;
	getURL(): string;
	getTitle(): string;
	executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
	insertCSS(css: string): Promise<string>;
	send(channel: string, ...args: unknown[]): void;
	openDevTools(): void;
	closeDevTools(): void;
	isDevToolsOpened(): boolean;
	isLoading(): boolean;
	setUserAgent(ua: string): void;
	getUserAgent(): string;
	__vibeosWebviewAgent: WebviewAgentTarget;
}

interface RunnerCallbacks {
	onState?(state: {
		url: string;
		title: string;
		loading: boolean;
		canGoBack: boolean;
		canGoForward: boolean;
	}): void;
	onError?(url: string, message: string): void;
	onOpenTab?(url: string, foreground: boolean): void;
	onFocus?(): void;
}

interface ProxyRunnerSession {
	iframe: HTMLIFrameElement;
	ready: boolean;
	initialized: boolean;
	pendingUrl: string | null;
	currentUrl: string;
	title: string;
	loading: boolean;
	canGoBack: boolean;
	canGoForward: boolean;
	queue: Array<Record<string, unknown>>;
	callbacks: RunnerCallbacks;
	post(message: Record<string, unknown>): void;
	navigate(url: string): void;
	dispose(): void;
}

interface BridgeContext {
	win: Window;
	baseOrigin: string;
	sessions: Map<HTMLIFrameElement, ProxyRunnerSession>;
	targets: Map<string, WebviewAgentTarget>;
	activeTargetId: string | null;
	nextTargetSeq: number;
	cssSeq: number;
	cleanup: () => void;
}

const installedBridges = new WeakMap<Window, BridgeContext>();

function resolveBaseOrigin(targetWindow: Window): string {
	try {
		const origin = targetWindow.location?.origin;
		if (origin && origin !== 'null' && /^https?:\/\//i.test(origin)) {
			return origin;
		}
	} catch {
		// Ignore restricted location access.
	}
	try {
		if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
			if (/^https?:\/\//i.test(window.location.origin)) {
				return window.location.origin;
			}
		}
	} catch {
		// Ignore restricted host location access.
	}
	return 'https://vibeos.fracit.al';
}

export function shouldProxyExternalUrl(rawUrl: string, targetWindow?: Window): boolean {
	const trimmed = rawUrl.trim();
	if (!trimmed) return false;
	if (!/^https?:\/\//i.test(trimmed)) return false;

	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return false;
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		return false;
	}

	const host = parsed.hostname.toLowerCase();
	if (INTERNAL_HOST_EXACT.has(host)) return false;
	for (const suffix of INTERNAL_HOST_SUFFIXES) {
		if (host.endsWith(suffix)) return false;
	}

	try {
		const ownHost = targetWindow?.location?.hostname?.toLowerCase();
		if (ownHost && host === ownHost) return false;
	} catch {
		// Ignore cross-origin location read.
	}

	const pathname = parsed.pathname || '/';
	for (const prefix of INTERNAL_PATH_PREFIXES) {
		if (pathname.startsWith(prefix)) return false;
	}

	return true;
}

export function buildProxyRunnerUrl(targetUrl: string, targetWindow?: Window): string {
	const base = targetWindow ? resolveBaseOrigin(targetWindow) : resolveBaseOrigin(window);
	return `${base}${PROXY_RUNNER_PATH}?url=${encodeURIComponent(targetUrl)}`;
}

function getInnerContentContext(iframe: HTMLIFrameElement): { win: Window; doc: Document } | null {
	try {
		const outerDoc = iframe.contentDocument;
		const outerWin = iframe.contentWindow;
		if (!outerWin || !outerDoc) return null;

		// proxy-runner.html nests the Stomp-proxied document inside <iframe id="frame">.
		const runnerInner = outerDoc.getElementById('frame');
		if (runnerInner && runnerInner.tagName === 'IFRAME') {
			const innerFrame = runnerInner as HTMLIFrameElement;
			const innerWin = innerFrame.contentWindow;
			const innerDoc = innerFrame.contentDocument;
			if (innerWin && innerDoc) {
				return { win: innerWin, doc: innerDoc };
			}
		}
		return { win: outerWin, doc: outerDoc };
	} catch {
		return null;
	}
}

async function evalInIframe(iframe: HTMLIFrameElement, code: string): Promise<unknown> {
	const ctx = getInnerContentContext(iframe);
	if (!ctx) {
		throw new Error('Webview document is not accessible yet');
	}
	const evalFn = (ctx.win as unknown as { eval?: (src: string) => unknown }).eval;
	if (typeof evalFn === 'function') {
		return await Promise.resolve(evalFn.call(ctx.win, code));
	}
	const FnCtor = (ctx.win as unknown as { Function?: FunctionConstructor }).Function ?? Function;
	return await Promise.resolve(new FnCtor(code)());
}

function insertCssInIframe(iframe: HTMLIFrameElement, css: string, key: string): string {
	const ctx = getInnerContentContext(iframe);
	if (!ctx) return key;
	const style = ctx.doc.createElement('style');
	style.setAttribute('data-vibeos-webview-css', key);
	style.textContent = css;
	(ctx.doc.head ?? ctx.doc.documentElement)?.appendChild(style);
	return key;
}

function getDomTextFromIframe(iframe: HTMLIFrameElement): string {
	const ctx = getInnerContentContext(iframe);
	if (!ctx) return '';
	return ((ctx.doc.body as HTMLElement | null)?.innerText ?? ctx.doc.body?.textContent ?? '').trim();
}

function clickInIframe(iframe: HTMLIFrameElement, selector: string): boolean {
	const ctx = getInnerContentContext(iframe);
	if (!ctx) return false;
	const el = ctx.doc.querySelector(selector) as HTMLElement | null;
	if (!el) return false;
	try {
		el.scrollIntoView?.({ block: 'center', inline: 'center' });
	} catch {
		// Ignore scrollIntoView errors on detached elements.
	}
	try {
		el.focus?.();
	} catch {
		// Ignore focus errors.
	}
	const MouseEv = (ctx.win as unknown as { MouseEvent?: typeof MouseEvent }).MouseEvent ?? MouseEvent;
	el.dispatchEvent(new MouseEv('mousedown', { bubbles: true, cancelable: true }));
	el.dispatchEvent(new MouseEv('mouseup', { bubbles: true, cancelable: true }));
	el.click();
	return true;
}

function typeInIframe(iframe: HTMLIFrameElement, selector: string, text: string): boolean {
	const ctx = getInnerContentContext(iframe);
	if (!ctx) return false;
	const el = ctx.doc.querySelector(selector) as HTMLElement | null;
	if (!el) return false;
	try {
		el.focus?.();
	} catch {
		// Ignore focus errors.
	}

	const tag = el.tagName.toUpperCase();
	const EventCtor = (ctx.win as unknown as { Event?: typeof Event }).Event ?? Event;
	const InputEventCtor = (ctx.win as unknown as { InputEvent?: typeof InputEvent }).InputEvent ?? EventCtor;

	if (tag === 'INPUT' || tag === 'TEXTAREA') {
		const proto =
			tag === 'INPUT'
				? (ctx.win as unknown as { HTMLInputElement?: typeof HTMLInputElement }).HTMLInputElement?.prototype
				: (ctx.win as unknown as { HTMLTextAreaElement?: typeof HTMLTextAreaElement }).HTMLTextAreaElement
						?.prototype;
		const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
		if (setter) {
			setter.call(el, text);
		} else {
			(el as HTMLInputElement | HTMLTextAreaElement).value = text;
		}
		el.dispatchEvent(new InputEventCtor('input', { bubbles: true }));
		el.dispatchEvent(new EventCtor('change', { bubbles: true }));
		return true;
	}

	if (el.isContentEditable) {
		el.textContent = text;
		el.dispatchEvent(new InputEventCtor('input', { bubbles: true }));
		return true;
	}

	return false;
}

function createRunnerSession(
	ctx: BridgeContext,
	iframe: HTMLIFrameElement,
	initialUrl: string,
	callbacks: RunnerCallbacks = {}
): ProxyRunnerSession {
	const existing = ctx.sessions.get(iframe);
	if (existing) {
		existing.callbacks = callbacks;
		existing.navigate(initialUrl);
		return existing;
	}

	const session: ProxyRunnerSession = {
		iframe,
		ready: false,
		initialized: false,
		pendingUrl: initialUrl,
		currentUrl: initialUrl,
		title: '',
		loading: true,
		canGoBack: false,
		canGoForward: false,
		queue: [],
		callbacks,
		post(message: Record<string, unknown>): void {
			if (!session.ready) {
				session.queue.push(message);
				return;
			}
			try {
				session.iframe.contentWindow?.postMessage(
					{ channel: PROXY_RUNNER_CHANNEL, ...message },
					ctx.baseOrigin
				);
			} catch {
				// Frame may have been unloaded or detached.
			}
		},
		navigate(url: string): void {
			session.currentUrl = url;
			session.loading = true;
			session.iframe.dataset.vibeosOriginalSrc = url;
			if (!session.initialized) {
				session.pendingUrl = url;
				const runnerSrc = `${ctx.baseOrigin}${PROXY_RUNNER_PATH}?url=${encodeURIComponent(url)}`;
				if (session.iframe.getAttribute('src') !== runnerSrc) {
					session.iframe.dataset.vibeosProxied = '1';
					session.iframe.setAttribute('src', runnerSrc);
				}
				return;
			}
			session.post({ type: 'navigate', url });
		},
		dispose(): void {
			ctx.sessions.delete(iframe);
			session.queue.length = 0;
			session.ready = false;
			session.initialized = false;
		},
	};

	ctx.sessions.set(iframe, session);
	const runnerSrc = `${ctx.baseOrigin}${PROXY_RUNNER_PATH}?url=${encodeURIComponent(initialUrl)}`;
	iframe.dataset.vibeosProxied = '1';
	iframe.dataset.vibeosOriginalSrc = initialUrl;
	iframe.setAttribute('src', runnerSrc);
	return session;
}

function registerAgentTarget(ctx: BridgeContext, target: WebviewAgentTarget): () => void {
	ctx.targets.set(target.id, target);
	ctx.activeTargetId = target.id;
	return () => {
		ctx.targets.delete(target.id);
		if (ctx.activeTargetId === target.id) {
			const remaining = Array.from(ctx.targets.keys());
			ctx.activeTargetId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
		}
	};
}

function createWindowAgentApi(ctx: BridgeContext): VibeosWebviewAgentApi {
	const resolveTarget = (targetId?: string): WebviewAgentTarget => {
		const target = targetId
			? ctx.targets.get(targetId)
			: ctx.activeTargetId
				? ctx.targets.get(ctx.activeTargetId)
				: Array.from(ctx.targets.values()).pop();
		if (!target) {
			throw new Error('No active <webview> or proxied preview iframe found');
		}
		return target;
	};

	return {
		list: () =>
			Array.from(ctx.targets.values()).map((t) => ({
				id: t.id,
				tagName: t.tagName,
				url: t.getUrl(),
				title: t.getTitle(),
				loading: t.isLoading(),
			})),
		getActive: () => {
			if (ctx.activeTargetId && ctx.targets.has(ctx.activeTargetId)) {
				return ctx.targets.get(ctx.activeTargetId) ?? null;
			}
			const all = Array.from(ctx.targets.values());
			return all.length > 0 ? all[all.length - 1] : null;
		},
		navigate: (url, targetId) => resolveTarget(targetId).navigate(url),
		evalJs: (code, targetId) => resolveTarget(targetId).evalJs(code),
		getDomText: (targetId) => resolveTarget(targetId).getDomText(),
		click: (selector, targetId) => resolveTarget(targetId).click(selector),
		type: (selector, text, targetId) => resolveTarget(targetId).type(selector, text),
		getUrl: (targetId) => resolveTarget(targetId).getUrl(),
		getTitle: (targetId) => resolveTarget(targetId).getTitle(),
	};
}

function defineWebviewElement(ctx: BridgeContext): void {
	const win = ctx.win as Window & {
		customElements?: CustomElementRegistry;
		HTMLElement?: typeof HTMLElement;
		CustomEvent?: typeof CustomEvent;
	};
	if (!win.customElements || !win.HTMLElement) return;
	if (win.customElements.get('webview')) return;

	const BaseHTMLElement = win.HTMLElement;
	const CustomEventCtor = win.CustomEvent ?? CustomEvent;

	class VibeosWebviewElement extends BaseHTMLElement implements ElectronWebviewElement {
		static get observedAttributes(): string[] {
			return ['src', 'useragent', 'preload', 'partition', 'allowpopups'];
		}

		private readonly _iframe: HTMLIFrameElement;
		private readonly _targetId: string;
		private _session: ProxyRunnerSession | null = null;
		private _url = '';
		private _title = '';
		private _loading = false;
		private _canGoBack = false;
		private _canGoForward = false;
		private _devToolsOpen = false;
		private _userAgent =
			typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : '';
		private _unregisterAgent: (() => void) | null = null;
		private _syncingSrcAttr = false;

		public readonly __vibeosWebviewAgent: WebviewAgentTarget;

		constructor() {
			super();
			this._targetId = `webview-${++ctx.nextTargetSeq}`;

			const doc = win.document;
			const shadow = this.attachShadow({ mode: 'open' });
			const style = doc.createElement('style');
			style.textContent =
				':host{display:flex;width:100%;height:100%;min-width:0;min-height:0;}' +
				'iframe{flex:1 1 auto;width:100%;height:100%;border:0;display:block;background:#ffffff;}';
			const iframe = doc.createElement('iframe');
			iframe.style.width = '100%';
			iframe.style.height = '100%';
			iframe.style.border = '0';
			iframe.style.display = 'block';
			iframe.dataset.vibeosProxied = '1';
			iframe.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');
			shadow.append(style, iframe);
			this._iframe = iframe;

			iframe.addEventListener('load', () => {
				if (this._session) return;
				this._loading = false;
				try {
					const innerCtx = getInnerContentContext(iframe);
					if (innerCtx?.doc?.title) {
						this._setTitle(innerCtx.doc.title);
					}
					if (innerCtx?.win?.location?.href && innerCtx.win.location.href !== 'about:blank') {
						this._url = innerCtx.win.location.href;
					}
				} catch {
					// Ignore cross-origin frame reads.
				}
				this._emitElectronEvent('dom-ready');
				this._emitElectronEvent('did-finish-load');
				this._emitElectronEvent('did-stop-loading');
			});

			this.__vibeosWebviewAgent = {
				id: this._targetId,
				tagName: 'WEBVIEW',
				navigate: (url: string) => this.loadURL(url),
				evalJs: (code: string) => this.executeJavaScript(code),
				getDomText: async () => getDomTextFromIframe(this._iframe),
				click: async (selector: string) => clickInIframe(this._iframe, selector),
				type: async (selector: string, text: string) => typeInIframe(this._iframe, selector, text),
				getUrl: () => this.getURL(),
				getTitle: () => this.getTitle(),
				isLoading: () => this.isLoading(),
			};
		}

		connectedCallback(): void {
			if (!this._unregisterAgent) {
				this._unregisterAgent = registerAgentTarget(ctx, this.__vibeosWebviewAgent);
			}
			const initialUa = this.getAttribute('useragent');
			if (initialUa) this._userAgent = initialUa;
			const initialSrc = this.getAttribute('src');
			if (initialSrc && initialSrc !== this._url) {
				void this.loadURL(initialSrc);
			}
		}

		disconnectedCallback(): void {
			this._session?.dispose();
			this._session = null;
			this._unregisterAgent?.();
			this._unregisterAgent = null;
		}

		attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
			if (oldValue === newValue) return;
			if (name === 'src' && !this._syncingSrcAttr && newValue) {
				void this.loadURL(newValue);
			} else if (name === 'useragent' && newValue) {
				this._userAgent = newValue;
			}
		}

		get src(): string {
			return this._url || this.getAttribute('src') || '';
		}

		set src(value: string) {
			void this.loadURL(value);
		}

		get useragent(): string {
			return this._userAgent;
		}

		set useragent(value: string) {
			this.setUserAgent(value);
		}

		private _emitElectronEvent(type: string, props?: Record<string, unknown>): void {
			const ev = new CustomEventCtor(type, {
				bubbles: false,
				cancelable: false,
				detail: props ?? {},
			});
			if (props) {
				for (const [k, v] of Object.entries(props)) {
					try {
						Object.defineProperty(ev, k, { value: v, enumerable: true, configurable: true });
					} catch {
						// Ignore non-configurable event properties.
					}
				}
			}
			this.dispatchEvent(ev);
		}

		private _setTitle(nextTitle: string): void {
			const clean = nextTitle.trim();
			if (!clean || clean === this._title) return;
			this._title = clean;
			this._emitElectronEvent('page-title-updated', { title: clean, explicitSet: true });
		}

		public async loadURL(url: string, _options?: unknown): Promise<void> {
			const trimmed = (url || '').trim();
			if (!trimmed) return;
			ctx.activeTargetId = this._targetId;
			this._url = trimmed;
			this._syncingSrcAttr = true;
			try {
				if (this.getAttribute('src') !== trimmed) {
					this.setAttribute('src', trimmed);
				}
			} finally {
				this._syncingSrcAttr = false;
			}

			this._loading = true;
			this._emitElectronEvent('did-start-loading');

			if (shouldProxyExternalUrl(trimmed, ctx.win)) {
				const wasLoadingRef = { value: true };
				this._session = createRunnerSession(ctx, this._iframe, trimmed, {
					onState: (state) => {
						const prevUrl = this._url;
						const prevLoading = wasLoadingRef.value;
						if (state.url) this._url = state.url;
						this._canGoBack = state.canGoBack;
						this._canGoForward = state.canGoForward;
						this._loading = state.loading;
						wasLoadingRef.value = state.loading;

						if (state.title) {
							this._setTitle(state.title);
						}
						if (state.url && state.url !== prevUrl) {
							this._emitElectronEvent('did-navigate', { url: state.url });
						}
						if (prevLoading && !state.loading) {
							this._emitElectronEvent('did-navigate', { url: this._url });
							this._emitElectronEvent('dom-ready');
							this._emitElectronEvent('did-finish-load');
							this._emitElectronEvent('did-stop-loading');
						} else if (!prevLoading && state.loading) {
							this._emitElectronEvent('did-start-loading');
						}
					},
					onError: (failedUrl, message) => {
						this._loading = false;
						wasLoadingRef.value = false;
						this._emitElectronEvent('did-fail-load', {
							errorCode: -2,
							errorDescription: message,
							validatedURL: failedUrl || this._url,
							isMainFrame: true,
						});
						this._emitElectronEvent('did-stop-loading');
					},
					onOpenTab: (targetUrl) => {
						this._emitElectronEvent('new-window', { url: targetUrl });
					},
					onFocus: () => {
						ctx.activeTargetId = this._targetId;
					},
				});
				return;
			}

			// Non-external URL (about:, blob:, data:, localhost, or same-origin app URL).
			if (this._session) {
				this._session.dispose();
				this._session = null;
			}
			this._iframe.setAttribute('src', trimmed);
			this._emitElectronEvent('did-navigate', { url: trimmed });
		}

		public reload(): void {
			if (this._session) {
				this._loading = true;
				this._emitElectronEvent('did-start-loading');
				this._session.post({ type: 'reload' });
				return;
			}
			try {
				this._iframe.contentWindow?.location.reload();
			} catch {
				if (this._url) this._iframe.setAttribute('src', this._url);
			}
		}

		public reloadIgnoringCache(): void {
			this.reload();
		}

		public stop(): void {
			this._loading = false;
			if (this._session) {
				this._session.post({ type: 'stop' });
			} else {
				try {
					this._iframe.contentWindow?.stop();
				} catch {
					// Ignore stop errors.
				}
			}
			this._emitElectronEvent('did-stop-loading');
		}

		public goBack(): void {
			if (this._session) {
				this._session.post({ type: 'back' });
				return;
			}
			try {
				this._iframe.contentWindow?.history.back();
			} catch {
				// Ignore history errors.
			}
		}

		public goForward(): void {
			if (this._session) {
				this._session.post({ type: 'forward' });
				return;
			}
			try {
				this._iframe.contentWindow?.history.forward();
			} catch {
				// Ignore history errors.
			}
		}

		public canGoBack(): boolean {
			return this._canGoBack;
		}

		public canGoForward(): boolean {
			return this._canGoForward;
		}

		public getURL(): string {
			return this._url;
		}

		public getTitle(): string {
			if (this._title) return this._title;
			try {
				const innerCtx = getInnerContentContext(this._iframe);
				if (innerCtx?.doc?.title) return innerCtx.doc.title;
			} catch {
				// Ignore cross-origin title read.
			}
			return '';
		}

		public executeJavaScript(code: string, _userGesture?: boolean): Promise<unknown> {
			return evalInIframe(this._iframe, code);
		}

		public async insertCSS(css: string): Promise<string> {
			const key = `vibeos-css-${++ctx.cssSeq}`;
			return insertCssInIframe(this._iframe, css, key);
		}

		public send(channel: string, ...args: unknown[]): void {
			const innerCtx = getInnerContentContext(this._iframe);
			const target = innerCtx?.win ?? this._iframe.contentWindow;
			try {
				target?.postMessage({ type: 'electron-webview-ipc', channel, args }, '*');
			} catch {
				// Ignore postMessage failures on detached frames.
			}
		}

		public openDevTools(): void {
			this._devToolsOpen = true;
		}

		public closeDevTools(): void {
			this._devToolsOpen = false;
		}

		public isDevToolsOpened(): boolean {
			return this._devToolsOpen;
		}

		public isLoading(): boolean {
			return this._loading;
		}

		public setUserAgent(ua: string): void {
			this._userAgent = ua;
		}

		public getUserAgent(): string {
			return this._userAgent;
		}
	}

	try {
		win.customElements.define('webview', VibeosWebviewElement);
	} catch {
		// Ignore if another script defined <webview> concurrently.
	}
}

function maybeProxyIframeElement(ctx: BridgeContext, iframe: HTMLIFrameElement): void {
	if (iframe.dataset.vibeosNoProxy === '1') return;
	const rawSrc = iframe.getAttribute('src');
	if (!rawSrc) return;
	if (!shouldProxyExternalUrl(rawSrc, ctx.win)) return;

	// Avoid rewriting if already pointing at our proxy runner for this exact URL.
	const existingSession = ctx.sessions.get(iframe);
	if (existingSession && existingSession.currentUrl === rawSrc) {
		return;
	}

	const session = createRunnerSession(ctx, iframe, rawSrc, {
		onFocus: () => {
			const id = iframe.dataset.vibeosAgentId;
			if (id) ctx.activeTargetId = id;
		},
	});

	if (!iframe.dataset.vibeosAgentId) {
		const targetId = `iframe-${++ctx.nextTargetSeq}`;
		iframe.dataset.vibeosAgentId = targetId;
		const agentTarget: WebviewAgentTarget = {
			id: targetId,
			tagName: 'IFRAME',
			navigate: async (url: string) => {
				if (shouldProxyExternalUrl(url, ctx.win)) {
					session.navigate(url);
				} else {
					session.dispose();
					iframe.setAttribute('src', url);
				}
			},
			evalJs: (code: string) => evalInIframe(iframe, code),
			getDomText: async () => getDomTextFromIframe(iframe),
			click: async (selector: string) => clickInIframe(iframe, selector),
			type: async (selector: string, text: string) => typeInIframe(iframe, selector, text),
			getUrl: () => session.currentUrl || iframe.dataset.vibeosOriginalSrc || iframe.src || '',
			getTitle: () => session.title || getInnerContentContext(iframe)?.doc?.title || '',
			isLoading: () => session.loading,
		};
		registerAgentTarget(ctx, agentTarget);
		(iframe as HTMLIFrameElement & { __vibeosWebviewAgent?: WebviewAgentTarget }).__vibeosWebviewAgent =
			agentTarget;
	}
}

function scanSubtreeForExternalIframes(ctx: BridgeContext, root: Node): void {
	if (root.nodeType !== 1 && root.nodeType !== 9) return;
	if (root.nodeType === 1) {
		const el = root as Element;
		if (el.tagName === 'IFRAME') {
			maybeProxyIframeElement(ctx, el as HTMLIFrameElement);
		}
	}
	const container = root as Document | Element;
	if (typeof container.querySelectorAll !== 'function') return;
	const iframes = container.querySelectorAll('iframe[src]');
	for (let i = 0; i < iframes.length; i++) {
		maybeProxyIframeElement(ctx, iframes[i] as HTMLIFrameElement);
	}
}

export function installIdeWebviewBridge(targetWindow: Window): () => void {
	if (!targetWindow) return () => {};
	const existing = installedBridges.get(targetWindow);
	if (existing) return existing.cleanup;

	const baseOrigin = resolveBaseOrigin(targetWindow);
	const ctx: BridgeContext = {
		win: targetWindow,
		baseOrigin,
		sessions: new Map(),
		targets: new Map(),
		activeTargetId: null,
		nextTargetSeq: 0,
		cssSeq: 0,
		cleanup: () => {},
	};

	const onMessage = (event: MessageEvent): void => {
		const data = event.data as Record<string, unknown> | null;
		if (!data || typeof data !== 'object' || data.channel !== PROXY_RUNNER_CHANNEL) return;
		if (typeof data.type !== 'string') return;

		let matched: ProxyRunnerSession | null = null;
		for (const session of ctx.sessions.values()) {
			if (session.iframe.contentWindow === event.source) {
				matched = session;
				break;
			}
		}
		if (!matched) return;

		switch (data.type) {
			case 'ready': {
				matched.ready = true;
				if (!matched.initialized) {
					matched.initialized = true;
					const initialUrl = matched.pendingUrl;
					matched.pendingUrl = null;
					matched.post({
						type: 'init',
						relay: DEFAULT_WISP_RELAY,
						url: initialUrl ?? undefined,
					});
				}
				while (matched.queue.length > 0) {
					const next = matched.queue.shift();
					if (next) matched.post(next);
				}
				break;
			}
			case 'state': {
				matched.canGoBack = data.canGoBack === true;
				matched.canGoForward = data.canGoForward === true;
				matched.loading = data.loading === true;
				if (typeof data.url === 'string' && data.url) {
					matched.currentUrl = data.url;
				}
				if (typeof data.title === 'string') {
					matched.title = data.title;
				}
				matched.callbacks.onState?.({
					url: matched.currentUrl,
					title: matched.title,
					loading: matched.loading,
					canGoBack: matched.canGoBack,
					canGoForward: matched.canGoForward,
				});
				break;
			}
			case 'error': {
				matched.loading = false;
				const failedUrl = typeof data.url === 'string' ? data.url : matched.currentUrl;
				const message = typeof data.message === 'string' ? data.message : 'Proxy load failed';
				matched.callbacks.onError?.(failedUrl, message);
				break;
			}
			case 'openTab': {
				if (typeof data.url === 'string' && data.url) {
					matched.callbacks.onOpenTab?.(data.url, data.foreground !== false);
				}
				break;
			}
			case 'focus': {
				matched.callbacks.onFocus?.();
				break;
			}
		}
	};

	targetWindow.addEventListener('message', onMessage);
	defineWebviewElement(ctx);

	(targetWindow as Window & { __vibeosWebviewAgent?: VibeosWebviewAgentApi }).__vibeosWebviewAgent =
		createWindowAgentApi(ctx);

	let observer: MutationObserver | null = null;
	const startObserver = (): void => {
		if (observer) return;
		const doc = targetWindow.document;
		const root = doc?.documentElement;
		if (!root) return;
		scanSubtreeForExternalIframes(ctx, doc);

		const ObserverCtor =
			(targetWindow as unknown as { MutationObserver?: typeof MutationObserver }).MutationObserver ??
			(typeof MutationObserver !== 'undefined' ? MutationObserver : null);
		if (!ObserverCtor) return;

		observer = new ObserverCtor((mutations) => {
			for (const mutation of mutations) {
				if (mutation.type === 'attributes' && mutation.attributeName === 'src') {
					const target = mutation.target;
					if (target && target.nodeType === 1 && (target as Element).tagName === 'IFRAME') {
						maybeProxyIframeElement(ctx, target as HTMLIFrameElement);
					}
					continue;
				}
				if (mutation.type === 'childList') {
					for (let i = 0; i < mutation.addedNodes.length; i++) {
						scanSubtreeForExternalIframes(ctx, mutation.addedNodes[i]);
					}
					for (let i = 0; i < mutation.removedNodes.length; i++) {
						const removed = mutation.removedNodes[i];
						if (removed.nodeType === 1 && (removed as Element).tagName === 'IFRAME') {
							const frame = removed as HTMLIFrameElement;
							ctx.sessions.get(frame)?.dispose();
							const agentId = frame.dataset.vibeosAgentId;
							if (agentId) {
								ctx.targets.delete(agentId);
							}
						}
					}
				}
			}
		});
		observer.observe(root, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ['src'],
		});
	};

	if (targetWindow.document?.documentElement) {
		startObserver();
	} else {
		targetWindow.addEventListener('DOMContentLoaded', startObserver, { once: true });
	}

	ctx.cleanup = () => {
		targetWindow.removeEventListener('message', onMessage);
		targetWindow.removeEventListener('DOMContentLoaded', startObserver);
		if (observer) {
			observer.disconnect();
			observer = null;
		}
		for (const session of ctx.sessions.values()) {
			session.dispose();
		}
		ctx.sessions.clear();
		ctx.targets.clear();
		installedBridges.delete(targetWindow);
	};

	installedBridges.set(targetWindow, ctx);
	return ctx.cleanup;
}
