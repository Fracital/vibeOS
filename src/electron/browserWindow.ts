// Electron-compatible BrowserWindow backed by vibeOS DesktopAPI.
import type { DesktopAPI, DesktopWindow } from '../dom/types';
import { emitDefaultIpcToRenderer, type IpcBus } from './ipc';

export interface WebPreferences {
	preload?: string;
	nodeIntegration?: boolean;
	contextIsolation?: boolean;
	sandbox?: boolean;
}

export interface BrowserWindowOptions {
	title?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	icon?: string;
	appId?: string;
	backgroundColor?: string;
	resizable?: boolean;
	show?: boolean;
	webPreferences?: WebPreferences;
	api?: DesktopAPI;
	ipcBus?: IpcBus;
}

export type BrowserWindowEvent = 'closed' | 'focus' | 'ready-to-show';
export type BrowserWindowRenderFn = (container: HTMLElement, win: DesktopWindow) => void | (() => void);

export interface WebContents {
	send(channel: string, ...args: unknown[]): void;
	getURL(): string;
	getTitle(): string;
	on(channel: string, listener: (...args: unknown[]) => void): () => void;
}

let defaultDesktopAPI: DesktopAPI | null = null;
const activeWindows = new Set<BrowserWindow>();

export class BrowserWindow {
	private api: DesktopAPI | null;
	private ipcBus: IpcBus | null;
	private desktopWindow: DesktopWindow | null = null;
	private title: string;
	private width: number;
	private height: number;
	private minWidth: number | undefined;
	private minHeight: number | undefined;
	private icon: string | undefined;
	private appId: string | undefined;
	private backgroundColor: string | undefined;
	private resizable: boolean;
	private currentUrl = '';
	private destroyed = false;
	private listeners = new Map<BrowserWindowEvent, Set<() => void>>();
	private webContentsListeners = new Map<string, Set<(...args: unknown[]) => void>>();
	private disconnectObserver: (() => void) | null = null;

	public readonly webPreferences: WebPreferences;
	public readonly webContents: WebContents;

	public static setDesktopAPI(api: DesktopAPI): void {
		defaultDesktopAPI = api;
	}

	public static getAllWindows(): BrowserWindow[] {
		return [...activeWindows];
	}

	public constructor(options: BrowserWindowOptions = {}) {
		this.api = options.api ?? defaultDesktopAPI;
		this.ipcBus = options.ipcBus ?? null;
		this.title = options.title ?? 'Electron';
		this.width = options.width ?? 960;
		this.height = options.height ?? 640;
		this.minWidth = options.minWidth;
		this.minHeight = options.minHeight;
		this.icon = options.icon;
		this.appId = options.appId;
		this.backgroundColor = options.backgroundColor;
		this.resizable = options.resizable ?? true;
		this.webPreferences = {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			...options.webPreferences,
		};

		this.webContents = {
			send: (channel: string, ...args: unknown[]): void => {
				if (this.destroyed) return;
				const local = this.webContentsListeners.get(channel);
				if (local) {
					for (const listener of [...local]) {
						listener(...args);
					}
				}
				if (this.ipcBus) {
					this.ipcBus.emitToRenderer(channel, ...args);
				} else {
					emitDefaultIpcToRenderer(channel, ...args);
				}
			},
			getURL: (): string => this.currentUrl,
			getTitle: (): string => this.title,
			on: (channel: string, listener: (...args: unknown[]) => void): (() => void) => {
				let set = this.webContentsListeners.get(channel);
				if (!set) {
					set = new Set();
					this.webContentsListeners.set(channel, set);
				}
				set.add(listener);
				return () => {
					set?.delete(listener);
				};
			},
		};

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

	private emit(event: BrowserWindowEvent): void {
		const set = this.listeners.get(event);
		if (!set || set.size === 0) return;
		for (const cb of [...set]) {
			cb();
		}
	}

	private handleClosed(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.disconnectObserver?.();
		this.disconnectObserver = null;
		this.desktopWindow = null;
		activeWindows.delete(this);
		this.emit('closed');
		this.listeners.clear();
		this.webContentsListeners.clear();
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

	public async loadURL(url: string): Promise<void> {
		if (this.destroyed) return;
		const api = this.requireApi();
		this.currentUrl = url;

		if (this.desktopWindow) {
			this.disconnectObserver?.();
			this.disconnectObserver = null;
			this.desktopWindow.close();
			this.desktopWindow = null;
		}

		if (/^https?:\/\//i.test(url)) {
			const win = api.openWebApp(this.title, url, this.icon, this.width, this.height);
			this.desktopWindow = win;
			this.applyWindowStyle(win);
			this.watchExternalWindow(win);
			this.emit('ready-to-show');
			return;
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
			container.replaceChildren(frame);
		});
	}

	public async loadHTML(html: string): Promise<void> {
		if (this.destroyed) return;
		this.currentUrl = 'about:srcdoc';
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
			container.replaceChildren(frame);
		});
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
			width: this.width,
			height: this.height,
			minWidth: this.minWidth,
			minHeight: this.minHeight,
			resizable: this.resizable,
			render: (desktopWin) => {
				this.desktopWindow = desktopWin;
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

	public show(): void {
		if (this.destroyed) return;
		if (!this.desktopWindow) {
			this.mountView(() => {});
		}
		this.focus();
	}

	public focus(): void {
		if (this.destroyed || !this.desktopWindow) return;
		this.desktopWindow.focus();
		this.emit('focus');
	}

	public close(): void {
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

	public on(event: BrowserWindowEvent, cb: () => void): this {
		let set = this.listeners.get(event);
		if (!set) {
			set = new Set();
			this.listeners.set(event, set);
		}
		set.add(cb);
		return this;
	}

	public off(event: BrowserWindowEvent, cb: () => void): this {
		const set = this.listeners.get(event);
		if (set) {
			set.delete(cb);
			if (set.size === 0) this.listeners.delete(event);
		}
		return this;
	}
}
