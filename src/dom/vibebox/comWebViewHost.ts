// Browser DOM host for Win32 COM WebView / MSHTML / CoreWebView2 / Supermium shims.
// Mounts a real Stomp-proxied <iframe> positioned and clipped pixel-exact to the Win32
// COM HWND client rect inside the VM viewport, with focus isolation and contextmenu capture.

import { mountProxiedWebview } from '../browser';
import {
	ROBLOX_BASE_URL,
	ROBLOX_STOMP_ORIGIN,
	encodeStompProxyUrl,
	isRobloxOriginUrl,
	type ComClientRect,
	type WebViewComHostBridge,
	type WebViewCookieForwardConfig,
} from '../../nt/com/webViewComShim';

export interface ComWebViewViewportMetrics {
	guestWidth: number;
	guestHeight: number;
	viewportWidth: number;
	viewportHeight: number;
}

interface MountedComFrame {
	viewId: number;
	kind: 'webbrowser2' | 'webview2' | 'supermium';
	hwnd: number;
	wrapper: HTMLDivElement;
	iframe: HTMLIFrameElement;
	rect: ComClientRect;
	visible: boolean;
	active: boolean;
	detachProxy: (() => void) | null;
	navSeq: number;
}

export interface ComWebViewCookieForwarder {
	cookieOrigin?: string;
	stompOrigin?: string;
	getCookies?: (origin: string) => string;
}

export class ComWebViewDomHost implements WebViewComHostBridge {
	private readonly overlay: HTMLDivElement;
	private readonly frames = new Map<number, MountedComFrame>();
	private metrics: ComWebViewViewportMetrics;
	private readonly onFocusHwnd?: (hwnd: number) => void;
	private readonly contextMenuHandler: (ev: Event) => void;
	private cookieForwarder: ComWebViewCookieForwarder | null = null;

	constructor(
		container: HTMLElement,
		metrics: ComWebViewViewportMetrics,
		onFocusHwnd?: (hwnd: number) => void,
		cookieForwarder?: ComWebViewCookieForwarder,
	) {
		this.metrics = { ...metrics };
		this.onFocusHwnd = onFocusHwnd;
		this.cookieForwarder = cookieForwarder ?? null;

		const overlay = document.createElement('div');
		overlay.className = 'vibebox-com-webview-overlay';
		overlay.style.position = 'absolute';
		overlay.style.inset = '0';
		overlay.style.overflow = 'hidden';
		overlay.style.pointerEvents = 'none';
		overlay.style.zIndex = '24';

		this.contextMenuHandler = (ev: Event): void => {
			ev.preventDefault();
		};
		overlay.addEventListener('contextmenu', this.contextMenuHandler);
		container.appendChild(overlay);
		this.overlay = overlay;
	}

	updateViewportMetrics(metrics: ComWebViewViewportMetrics): void {
		this.metrics = { ...metrics };
		for (const frame of this.frames.values()) {
			this.applyFrameRect(frame);
		}
	}

	onCreate(
		viewId: number,
		kind: 'webbrowser2' | 'webview2' | 'supermium',
		hwnd: number,
		rect: ComClientRect,
	): void {
		const wrapper = document.createElement('div');
		wrapper.className = `vibebox-com-webview-slot vibebox-com-webview-${kind}`;
		wrapper.dataset.viewId = String(viewId);
		wrapper.dataset.hwnd = String(hwnd);
		wrapper.style.position = 'absolute';
		wrapper.style.overflow = 'hidden';
		wrapper.style.pointerEvents = 'auto';
		wrapper.style.background = '#ffffff';
		wrapper.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
		});
		wrapper.addEventListener('pointerdown', (ev) => {
			ev.stopPropagation();
			this.onFocusHwnd?.(hwnd);
		});

		const iframe = document.createElement('iframe');
		iframe.className = 'vibebox-com-webview-iframe';
		iframe.style.width = '100%';
		iframe.style.height = '100%';
		iframe.style.border = '0';
		iframe.style.display = 'block';
		iframe.setAttribute('referrerpolicy', 'no-referrer');
		iframe.addEventListener('contextmenu', (ev) => {
			ev.preventDefault();
		});

		wrapper.appendChild(iframe);
		this.overlay.appendChild(wrapper);

		const mounted: MountedComFrame = {
			viewId,
			kind,
			hwnd,
			wrapper,
			iframe,
			rect: { ...rect },
			visible: true,
			active: true,
			detachProxy: null,
			navSeq: 0,
		};
		this.frames.set(viewId, mounted);
		this.applyFrameRect(mounted);
	}

	setCookieForwarding(forwarder: ComWebViewCookieForwarder | null): void {
		this.cookieForwarder = forwarder;
	}

	onNavigate(
		viewId: number,
		targetUrl: string,
		proxiedUrl: string,
		options?: WebViewCookieForwardConfig,
	): void {
		const frame = this.frames.get(viewId);
		if (!frame || !frame.active) return;
		const seq = ++frame.navSeq;
		if (frame.detachProxy) {
			frame.detachProxy();
			frame.detachProxy = null;
		}
		frame.iframe.removeAttribute('srcdoc');

		const isDirect =
			targetUrl === 'about:blank' ||
			/^(data:|blob:)/i.test(targetUrl) ||
			/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(targetUrl);
		if (isDirect) {
			frame.iframe.src = targetUrl;
			return;
		}

		const forwardOrigin =
			options?.cookieOrigin ||
			this.cookieForwarder?.cookieOrigin ||
			(isRobloxOriginUrl(targetUrl) ? ROBLOX_BASE_URL : '');
		const forwardedCookies =
			options?.cookies ??
			(forwardOrigin && this.cookieForwarder?.getCookies
				? this.cookieForwarder.getCookies(forwardOrigin)
				: '');
		const stompOrigin =
			options?.stompOrigin ||
			this.cookieForwarder?.stompOrigin ||
			ROBLOX_STOMP_ORIGIN;
		const proxyOptions = forwardOrigin
			? { cookieOrigin: forwardOrigin, cookies: forwardedCookies, stompOrigin }
			: undefined;

		const isActive = (): boolean => frame.active && frame.navSeq === seq;
		void mountProxiedWebview(frame.iframe, targetUrl, isActive, proxyOptions)
			.then((detach) => {
				if (isActive()) {
					frame.detachProxy = detach;
				} else {
					detach();
				}
			})
			.catch(() => {
				if (isActive()) {
					frame.iframe.src = proxiedUrl || encodeStompProxyUrl(targetUrl);
				}
			});
	}

	onNavigateToString(viewId: number, html: string): void {
		const frame = this.frames.get(viewId);
		if (!frame || !frame.active) return;
		frame.navSeq++;
		if (frame.detachProxy) {
			frame.detachProxy();
			frame.detachProxy = null;
		}
		frame.iframe.srcdoc = html;
	}

	onResize(viewId: number, rect: ComClientRect, visible: boolean): void {
		const frame = this.frames.get(viewId);
		if (!frame || !frame.active) return;
		frame.rect = { ...rect };
		frame.visible = visible;
		this.applyFrameRect(frame);
	}

	onPostWebMessage(viewId: number, json: string): void {
		const frame = this.frames.get(viewId);
		if (!frame || !frame.active) return;
		try {
			frame.iframe.contentWindow?.postMessage(json, '*');
		} catch {
			// Cross-origin frame may reject postMessage before load completes.
		}
	}

	onClose(viewId: number): void {
		const frame = this.frames.get(viewId);
		if (!frame) return;
		frame.active = false;
		if (frame.detachProxy) {
			frame.detachProxy();
			frame.detachProxy = null;
		}
		frame.wrapper.remove();
		this.frames.delete(viewId);
	}

	dispose(): void {
		for (const id of Array.from(this.frames.keys())) {
			this.onClose(id);
		}
		this.overlay.removeEventListener('contextmenu', this.contextMenuHandler);
		this.overlay.remove();
	}

	private applyFrameRect(frame: MountedComFrame): void {
		const { guestWidth, guestHeight, viewportWidth, viewportHeight } = this.metrics;
		const sx = guestWidth > 0 ? viewportWidth / guestWidth : 1;
		const sy = guestHeight > 0 ? viewportHeight / guestHeight : 1;

		const left = Math.max(0, Math.round(frame.rect.x * sx));
		const top = Math.max(0, Math.round(frame.rect.y * sy));
		const right = Math.min(viewportWidth, Math.round((frame.rect.x + frame.rect.width) * sx));
		const bottom = Math.min(viewportHeight, Math.round((frame.rect.y + frame.rect.height) * sy));
		const width = Math.max(0, right - left);
		const height = Math.max(0, bottom - top);

		frame.wrapper.style.left = `${left}px`;
		frame.wrapper.style.top = `${top}px`;
		frame.wrapper.style.width = `${width}px`;
		frame.wrapper.style.height = `${height}px`;
		frame.wrapper.style.display = frame.visible && width > 0 && height > 0 ? 'block' : 'none';
	}
}
