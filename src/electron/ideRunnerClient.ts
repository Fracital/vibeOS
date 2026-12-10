// Client-side Cross-Origin Site Isolation runner for Electron IDEs.
// Executes inside the isolated origin (Origin-Agent-Cluster: ?1) without booting
// XFCE, broadwayd, rootfs, or the Dusk kernel. All filesystem and host desktop
// operations execute over the transferred MessagePort back to the parent desktop.
import * as fsPromises from '../dom/fsPromises';
import {
	setRemoteFsDelegate,
	type RemoteFsDelegate,
	type SerializedDirent,
	type SerializedStats,
} from '../dom/fsPromises';
import { registerPortalGuestFs } from '../vgtk/platform/xdgPortal';
import { assetUrl, type DesktopAPI, type DesktopWindow, type WindowSpec } from '../dom/types';
import type { ClientPaintHost } from '../dom/xfwmClientPaint';
import { installIdeWebviewBridge } from './ideWebviewProxy';
import type {
	IdeHostEvent,
	IdeRpcRequest,
	IdeRpcResponse,
	IdeRunnerInitPayload,
	IsolatedIdeAppId,
} from './ideSandboxBridge';

export interface IdeWindowState {
	maximized: boolean;
	focused: boolean;
}

export interface IdeWindowControlBridge {
	minimize: () => Promise<void>;
	maximize: () => Promise<void>;
	unmaximize: () => Promise<void>;
	toggleMaximize: () => Promise<boolean>;
	close: () => Promise<void>;
	focus: () => Promise<void>;
	isMaximized: () => boolean;
	isFocused: () => boolean;
	onStateChange: (listener: (state: IdeWindowState) => void) => () => void;
	dragStart: (screenX: number, screenY: number) => void;
	dragMove: (dx: number, dy: number) => void;
	dragEnd: () => void;
	titlebarDblClick: () => Promise<boolean>;
	moveBy: (dx: number, dy: number) => void;
	setBounds: (x: number, y: number, width: number, height: number) => void;
	setFrameless: (frameless: boolean) => Promise<void>;
}

export interface IdeRunnerStatus {
	appId: string;
	sessionId: string;
	origin: string;
	hostOrigin: string;
	connected: boolean;
	launched: boolean;
	rpcCount: number;
	error?: string;
}

export interface IdeHostPtyBridge {
	spawn: (opts: {
		executable: string;
		args: string[];
		cwd: string;
		cols: number;
		rows: number;
		onData: (chunk: string) => void;
		onExit: (exitCode: number) => void;
	}) => Promise<{ ptyId: number; pid: number; cwd: string }>;
	write: (ptyId: number, data: Uint8Array) => void;
	resize: (ptyId: number, cols: number, rows: number, pixelWidth?: number, pixelHeight?: number) => void;
	kill: (ptyId: number, signal?: string) => void;
}

export interface IdeHostPuterBridge {
	chat: (
		messagesOrPrompt: string | ReadonlyArray<{ role: string; content: unknown }>,
		options?: {
			model?: string;
			stream?: boolean;
			onChunk?: (text: string) => void;
			temperature?: number;
			maxTokens?: number;
			enableTools?: boolean;
			cwd?: string;
		}
	) => Promise<string>;
	listModels: (forceRefresh?: boolean) => Promise<unknown[]>;
}

declare global {
	interface Window {
		__vibeosIdeRunnerStatus?: IdeRunnerStatus;
		__vibeosIdeHostBridge?: {
			showMessageBox: (options: Record<string, unknown>) => Promise<{ response: number; checkboxChecked: boolean }>;
			showFileChooser: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
			execCommand?: (
				command: string,
				cwd?: string
			) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
			pty?: IdeHostPtyBridge;
			puter?: IdeHostPuterBridge;
			windowControl?: IdeWindowControlBridge;
		};
	}
}

type RpcCall = <T = unknown>(method: string, params?: Record<string, unknown>, transfer?: Transferable[]) => Promise<T>;

function reconstructError(err: { message: string; name?: string; code?: string }): Error {
	const error = new Error(err.message || 'Remote IDE RPC error') as Error & { code?: string };
	if (err.name) error.name = err.name;
	if (err.code) error.code = err.code;
	return error;
}

function createRemoteFsDelegate(rpcCall: RpcCall): RemoteFsDelegate {
	return {
		stat: (path) => rpcCall<SerializedStats>('fs:stat', { path }),
		lstat: (path) => rpcCall<SerializedStats>('fs:lstat', { path }),
		readdir: (path, options) => rpcCall<string[] | SerializedDirent[]>('fs:readdir', { path, options }),
		readFile: (path) => rpcCall<Uint8Array>('fs:readFile', { path }),
		writeFile: (path, data, options) => rpcCall<void>('fs:writeFile', { path, data, options }),
		appendFile: (path, data, options) => rpcCall<void>('fs:appendFile', { path, data, options }),
		mkdir: (path, options) => rpcCall<void>('fs:mkdir', { path, options }),
		rm: (path, options) => rpcCall<void>('fs:rm', { path, options }),
		unlink: (path) => rpcCall<void>('fs:unlink', { path }),
		rmdir: (path, options) => rpcCall<void>('fs:rmdir', { path, options }),
		rename: (from, to) => rpcCall<void>('fs:rename', { from, to }),
		realpath: (path) => rpcCall<string>('fs:realpath', { path }),
		readlink: (path) => rpcCall<string>('fs:readlink', { path }),
		symlink: (target, path) => rpcCall<void>('fs:symlink', { target, path }),
		chmod: (path, mode) => rpcCall<void>('fs:chmod', { path, mode }),
		access: (path, mode) => rpcCall<void>('fs:access', { path, mode }),
		copyFile: (from, to, mode) => rpcCall<void>('fs:copyFile', { from, to, mode }),
		truncate: (path, length) => rpcCall<void>('fs:truncate', { path, length }),
	};
}

function createNoopClientPaintHost(): ClientPaintHost {
	return {
		schedule: () => {},
		dispose: () => {},
	} as unknown as ClientPaintHost;
}

function createFullBleedDesktopApi(
	root: HTMLElement,
	rpcCall: RpcCall,
	windowControl: IdeWindowControlBridge
): DesktopAPI {
	let windowCount = 0;

	const openWindow = (spec: WindowSpec): DesktopWindow => {
		const isPrimary = windowCount === 0;
		const zIndex = 10 + windowCount++;

		const container = document.createElement('div');
		container.className = 'vo-ide-runner-window';
		container.style.cssText =
			`position:absolute;inset:0;width:100%;height:100%;overflow:hidden;z-index:${zIndex};`;

		const controls = document.createElement('div');
		let closed = false;
		let cleanup: (() => void) | void;

		const desktopWin: DesktopWindow = {
			element: container,
			content: container,
			controls,
			setTitle: (title: string) => {
				if (closed) return;
				document.title = title;
				if (isPrimary) {
					void rpcCall('window:setTitle', { title }).catch(() => {});
				}
			},
			setIcon: (icon: string) => {
				if (closed || !isPrimary) return;
				void rpcCall('window:setIcon', { icon }).catch(() => {});
			},
			setAppId: () => {},
			setSize: () => {},
			setGeometryHints: () => {},
			attachClientPaint: () => createNoopClientPaintHost(),
			focus: () => {
				if (closed) return;
				void windowControl.focus().catch(() => {});
			},
			minimize: () => {
				if (closed) return;
				void windowControl.minimize().catch(() => {});
			},
			toggleMaximize: () => {
				if (closed) return;
				void windowControl.toggleMaximize().catch(() => {});
			},
			isMaximized: () => windowControl.isMaximized(),
			isFocused: () => windowControl.isFocused(),
			onStateChange: (listener) => windowControl.onStateChange(listener),
			bindDrag: () => () => {},
			beginMoveResize: () => {},
			setKeepAbove: () => {},
			isKeepAbove: () => false,
			bindTitlebar: () => () => {},
			close: () => {
				if (closed) return;
				if (spec.beforeClose && !spec.beforeClose()) return;
				closed = true;
				try {
					if (typeof cleanup === 'function') cleanup();
				} finally {
					container.remove();
					if (isPrimary) {
						void windowControl.close().catch(() => {});
					}
				}
			},
			setBounds: (left, top, width, height) => {
				if (closed || !isPrimary) return;
				windowControl.setBounds(left, top, width, height);
			},
			moveBy: (dx, dy) => {
				if (closed || !isPrimary) return;
				windowControl.moveBy(dx, dy);
			},
			setTransientFor: () => {},
			setModal: () => {},
		};

		root.appendChild(container);
		if (spec.title && isPrimary) {
			document.title = spec.title;
			void rpcCall('window:setTitle', { title: spec.title }).catch(() => {});
		}
		cleanup = spec.render(desktopWin);
		return desktopWin;
	};

	return {
		openWindow,
		openWebApp: (title, url, icon, width, height) => {
			void rpcCall('host:openWebApp', { title, url, icon, width, height }).catch(() => {});
			return openWindow({
				title,
				render: () => {},
			});
		},
		openBrowser: (url) => {
			if (url) {
				void rpcCall('host:openExternal', { url }).catch(() => {});
			}
		},
		openEmulator: () => {},
		openAppManager: () => {},
		changeWallpaper: () => {},
		getWallpaper: () => '',
	};
}

async function launchIdeInRunner(
	api: DesktopAPI,
	appId: IsolatedIdeAppId,
	options: IdeRunnerInitPayload['options']
): Promise<void> {
	switch (appId) {
		case 'vscode': {
			const { launchVSCode } = await import('./vscodeLauncher');
			await launchVSCode(api, {
				icon: assetUrl('/electron-apps/vscode/icon.png'),
				...(options.folder ? { folder: options.folder } : {}),
				...(options.file ? { file: options.file } : {}),
			});
			return;
		}
		case 'cursor': {
			const { launchCursor } = await import('./cursorLauncher');
			await launchCursor(api, {
				icon: assetUrl('/electron-apps/cursor/icon.png'),
				...(options.folder ? { folder: options.folder } : {}),
				...(options.file ? { file: options.file } : {}),
			});
			return;
		}
		case 'opencode': {
			const { launchOpenCodeDesktop } = await import('./opencodeLauncher');
			await launchOpenCodeDesktop(api, options.args ?? []);
			return;
		}
		case 'antigravity': {
			const { launchAntigravity } = await import('./aiAppsLauncher');
			await launchAntigravity(api, options.args ?? []);
			return;
		}
		case 'claude': {
			const { launchClaudeDesktop } = await import('./claudeDesktopShim');
			await launchClaudeDesktop(api, options.args ?? []);
			return;
		}
	}
}

function shouldPreventBrowserShortcut(event: KeyboardEvent): boolean {
	const key = event.key;
	if (!key) return false;
	if (key === 'F1' || key === 'F3' || key === 'F5') {
		return !event.altKey;
	}
	const mod = event.ctrlKey || event.metaKey;
	if (!mod || event.altKey) return false;
	const lower = key.toLowerCase();
	// Keep standard clipboard and edit defaults (Ctrl+C/V/X/A/Z/Y) intact in text inputs.
	if (lower === 'c' || lower === 'v' || lower === 'x' || lower === 'a' || lower === 'z' || lower === 'y') {
		return false;
	}
	if (event.shiftKey) {
		return lower === 'p' || lower === 'f' || lower === 's';
	}
	return (
		lower === 's' ||
		lower === 'o' ||
		lower === 'p' ||
		lower === 'f' ||
		lower === 'g' ||
		lower === 'h' ||
		lower === 'k' ||
		lower === 'l'
	);
}

function installRunnerBrowserShortcutGuard(): () => void {
	let altPressedAlone = false;

	const onCaptureKeyDown = (event: KeyboardEvent): void => {
		if (event.key === 'Alt' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
			if (!event.repeat) {
				altPressedAlone = true;
			}
			// Prevent Firefox and Chromium from focusing the browser's own menu bar on standalone Alt.
			event.preventDefault();
			return;
		}
		if (altPressedAlone) {
			altPressedAlone = false;
		}
	};

	const onCaptureKeyUp = (event: KeyboardEvent): void => {
		if (event.key === 'Alt') {
			if (altPressedAlone) {
				altPressedAlone = false;
				event.preventDefault();
				window.dispatchEvent(new CustomEvent('vibeos-alt-menu-toggle'));
			}
		}
	};

	const onWindowBlur = (): void => {
		altPressedAlone = false;
	};

	const onBubbleKeyDown = (event: KeyboardEvent): void => {
		if (!event.defaultPrevented && shouldPreventBrowserShortcut(event)) {
			event.preventDefault();
		}
	};
	const bindLast = (): void => {
		window.removeEventListener('keydown', onCaptureKeyDown, true);
		window.removeEventListener('keyup', onCaptureKeyUp, true);
		window.removeEventListener('blur', onWindowBlur);
		window.removeEventListener('keydown', onBubbleKeyDown, false);
		window.addEventListener('keydown', onCaptureKeyDown, true);
		window.addEventListener('keyup', onCaptureKeyUp, true);
		window.addEventListener('blur', onWindowBlur);
		window.addEventListener('keydown', onBubbleKeyDown, false);
	};
	bindLast();
	return bindLast;
}

function installRunnerDragRegionListener(windowControl: IdeWindowControlBridge): () => void {
	const interactiveSelector =
		'button, a, input, select, textarea, [contenteditable="true"], [role="button"], [role="menuitem"], [role="tab"], .monaco-action-bar, .menubar-menu-button, .window-controls-container, [data-testid="custom-window-controls"]';
	const titlebarSelector =
		'.part.titlebar, .titlebar-container, .titlebar-left, .titlebar-center, .titlebar-right, .titlebar-drag-region, [data-testid="titlebar"]';
	const rawAttrRegionRe = /(?:^|;)\s*(?:-webkit-)?app-region\s*:\s*(drag|no-drag)\b/i;

	const isDragTarget = (target: EventTarget | null, clientY?: number): boolean => {
		if (!target) return false;
		let cur: Element | null =
			target instanceof Element
				? target
				: target instanceof Node
					? target.parentElement
					: null;
		if (!cur) return false;
		if (cur.closest(interactiveSelector)) return false;
		let walker: Element | null = cur;
		while (walker) {
			const computed = window.getComputedStyle(walker);
			const inlineStyle = (walker as HTMLElement).style;
			let region = (
				computed.getPropertyValue('-webkit-app-region') ||
				computed.getPropertyValue('app-region') ||
				inlineStyle?.getPropertyValue('-webkit-app-region') ||
				inlineStyle?.getPropertyValue('app-region') ||
				''
			)
				.trim()
				.toLowerCase();
			if (!region) {
				const rawStyle = walker.getAttribute('style');
				if (rawStyle) {
					const m = rawAttrRegionRe.exec(rawStyle);
					if (m) region = m[1].toLowerCase();
				}
			}
			if (region === 'no-drag') return false;
			if (region === 'drag') return true;
			if (walker.matches(titlebarSelector)) return true;
			walker = walker.parentElement;
		}
		// Firefox strips -webkit-app-region from both CSSOM and inline styles,
		// so treat the top 38px titlebar band outside interactive controls as draggable.
		if (typeof clientY === 'number' && clientY <= 38) {
			return true;
		}
		return false;
	};

	let activeCleanup: (() => void) | null = null;

	const onPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || !isDragTarget(event.target, event.clientY)) return;
		event.preventDefault();
		activeCleanup?.();
		const startScreenX = event.screenX;
		const startScreenY = event.screenY;
		const pointerId = event.pointerId;
		const captureEl = event.target instanceof Element ? event.target : null;
		try {
			captureEl?.setPointerCapture(pointerId);
		} catch {
			// Ignore if element cannot capture pointer.
		}
		windowControl.dragStart(startScreenX, startScreenY);

		const onPointerMove = (moveEvent: PointerEvent): void => {
			if (moveEvent.pointerId !== pointerId) return;
			if ((moveEvent.buttons & 1) === 0) {
				stop();
				return;
			}
			windowControl.dragMove(moveEvent.screenX - startScreenX, moveEvent.screenY - startScreenY);
		};

		const onKeyDown = (keyEvent: KeyboardEvent): void => {
			if (keyEvent.key === 'Escape') stop();
		};

		const stop = (): void => {
			window.removeEventListener('pointermove', onPointerMove, true);
			window.removeEventListener('pointerup', stop, true);
			window.removeEventListener('pointercancel', stop, true);
			window.removeEventListener('keydown', onKeyDown, true);
			try {
				if (captureEl?.hasPointerCapture(pointerId)) {
					captureEl.releasePointerCapture(pointerId);
				}
			} catch {
				// Ignore release errors.
			}
			windowControl.dragEnd();
			activeCleanup = null;
		};

		activeCleanup = stop;
		window.addEventListener('pointermove', onPointerMove, true);
		window.addEventListener('pointerup', stop, true);
		window.addEventListener('pointercancel', stop, true);
		window.addEventListener('keydown', onKeyDown, true);
	};

	const onDblClick = (event: MouseEvent): void => {
		if (event.button !== 0 || !isDragTarget(event.target, event.clientY)) return;
		void windowControl.titlebarDblClick().catch(() => {});
	};

	document.addEventListener('pointerdown', onPointerDown, true);
	document.addEventListener('dblclick', onDblClick);
	return () => {
		activeCleanup?.();
		document.removeEventListener('pointerdown', onPointerDown, true);
		document.removeEventListener('dblclick', onDblClick);
	};
}

export function bootIdeRunnerClient(): void {
	const rebindShortcutGuard = installRunnerBrowserShortcutGuard();
	installIdeWebviewBridge(window);
	const params = new URLSearchParams(location.search);
	const appParam = params.get('app') || '';
	const sessionId = params.get('session') || '';
	const rawHostOrigin = params.get('hostOrigin') || '';
	let hostOrigin = '';
	try {
		if (rawHostOrigin) {
			const parsed = new URL(rawHostOrigin);
			if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
				hostOrigin = parsed.origin;
			}
		}
	} catch {
		hostOrigin = '';
	}

	const status: IdeRunnerStatus = {
		appId: appParam,
		sessionId,
		origin: location.origin,
		hostOrigin,
		connected: false,
		launched: false,
		rpcCount: 0,
	};
	window.__vibeosIdeRunnerStatus = status;

	document.documentElement.style.cssText = 'margin:0;padding:0;width:100vw;height:100vh;overflow:hidden;background:#181818;';
	document.body.style.cssText = 'margin:0;padding:0;width:100vw;height:100vh;overflow:hidden;background:#181818;';
	document.body.innerHTML = '';

	const mountRoot = document.createElement('div');
	mountRoot.id = 'vibeos-ide-runner-root';
	mountRoot.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;overflow:hidden;background:#181818;';
	document.body.appendChild(mountRoot);

	let initialized = false;

	const onInitMessage = (event: MessageEvent): void => {
		if (initialized) return;
		if (hostOrigin && event.origin !== hostOrigin) return;
		const payload = event.data as IdeRunnerInitPayload | null;
		if (!payload || payload.type !== 'vibeos-ide-runner-init') return;
		if (sessionId && payload.sessionId !== sessionId) return;
		const port = event.ports?.[0];
		if (!port) return;

		initialized = true;
		status.connected = true;
		window.removeEventListener('message', onInitMessage);

		let nextRpcId = 1;
		let nextPuterStreamId = 1;
		let currentMaximized = false;
		let currentFocused = true;
		const stateListeners = new Set<(state: IdeWindowState) => void>();
		const puterChunkListeners = new Map<number, (chunk: string) => void>();
		const ptyListeners = new Map<
			number,
			{ onData: (chunk: string) => void; onExit: (exitCode: number) => void }
		>();
		const pendingPtyData = new Map<number, string[]>();
		const pendingPtyExit = new Map<number, number>();
		const pending = new Map<
			number,
			{ resolve: (value: unknown) => void; reject: (reason?: unknown) => void }
		>();

		const notifyWindowState = (maximized: boolean, focused: boolean): void => {
			if (maximized === currentMaximized && focused === currentFocused) return;
			currentMaximized = maximized;
			currentFocused = focused;
			const snapshot: IdeWindowState = { maximized, focused };
			for (const listener of [...stateListeners]) {
				try {
					listener(snapshot);
				} catch {
					// Ignore listener errors.
				}
			}
		};

		port.onmessage = (portEvent: MessageEvent<IdeRpcResponse | IdeHostEvent>) => {
			const msg = portEvent.data;
			if (!msg) return;
			if ('event' in msg) {
				if (msg.event === 'window-state-changed') {
					notifyWindowState(Boolean(msg.maximized), Boolean(msg.focused));
					return;
				}
				if (msg.event === 'pty-data') {
					const listener = ptyListeners.get(msg.ptyId);
					if (listener) {
						try {
							listener.onData(msg.data);
						} catch {
							// Ignore listener errors.
						}
					} else {
						const buf = pendingPtyData.get(msg.ptyId) ?? [];
						buf.push(msg.data);
						pendingPtyData.set(msg.ptyId, buf);
					}
					return;
				}
				if (msg.event === 'pty-exit') {
					const listener = ptyListeners.get(msg.ptyId);
					if (listener) {
						ptyListeners.delete(msg.ptyId);
						pendingPtyData.delete(msg.ptyId);
						pendingPtyExit.delete(msg.ptyId);
						try {
							listener.onExit(msg.exitCode);
						} catch {
							// Ignore listener errors.
						}
					} else {
						pendingPtyExit.set(msg.ptyId, msg.exitCode);
					}
					return;
				}
				if (msg.event === 'puter-chat-chunk') {
					const listener = puterChunkListeners.get(msg.streamId);
					if (listener) {
						try {
							listener(msg.chunk);
						} catch {
							// Ignore listener errors.
						}
					}
					return;
				}
			}
			if (!('id' in msg) || typeof msg.id !== 'number') return;
			const entry = pending.get(msg.id);
			if (!entry) return;
			pending.delete(msg.id);
			if (msg.error) {
				entry.reject(reconstructError(msg.error));
			} else {
				entry.resolve(msg.result);
			}
		};
		port.start();

		const rpcCall: RpcCall = <T = unknown>(
			method: string,
			rpcParams: Record<string, unknown> = {},
			transfer?: Transferable[]
		): Promise<T> => {
			const id = nextRpcId++;
			status.rpcCount++;
			return new Promise<T>((resolve, reject) => {
				pending.set(id, {
					resolve: resolve as (value: unknown) => void,
					reject,
				});
				const request: IdeRpcRequest = { id, method, params: rpcParams };
				if (transfer && transfer.length > 0) {
					port.postMessage(request, transfer);
				} else {
					port.postMessage(request);
				}
			});
		};

		const rpcNotify = (method: string, rpcParams: Record<string, unknown> = {}): void => {
			const request: IdeRpcRequest = { id: 0, method, params: rpcParams };
			port.postMessage(request);
		};

		const windowControl: IdeWindowControlBridge = {
			minimize: () => rpcCall<void>('window:minimize', {}),
			maximize: () =>
				rpcCall<void>('window:maximize', {}).then(() => {
					notifyWindowState(true, currentFocused);
				}),
			unmaximize: () =>
				rpcCall<void>('window:unmaximize', {}).then(() => {
					notifyWindowState(false, currentFocused);
				}),
			toggleMaximize: () =>
				rpcCall<boolean>('window:toggleMaximize', {}).then((next) => {
					notifyWindowState(Boolean(next), currentFocused);
					return Boolean(next);
				}),
			close: () => rpcCall<void>('window:close', {}),
			focus: () => rpcCall<void>('window:focus', {}),
			isMaximized: () => currentMaximized,
			isFocused: () => currentFocused,
			onStateChange: (listener) => {
				stateListeners.add(listener);
				return () => {
					stateListeners.delete(listener);
				};
			},
			dragStart: (screenX, screenY) => rpcNotify('window:dragStart', { screenX, screenY }),
			dragMove: (dx, dy) => rpcNotify('window:dragMove', { dx, dy }),
			dragEnd: () => rpcNotify('window:dragEnd', {}),
			titlebarDblClick: () =>
				rpcCall<boolean>('window:titlebarDblClick', {}).then((next) => {
					notifyWindowState(Boolean(next), currentFocused);
					return Boolean(next);
				}),
			moveBy: (dx, dy) => rpcNotify('window:moveBy', { dx, dy }),
			setBounds: (x, y, width, height) => rpcNotify('window:setBounds', { x, y, width, height }),
			setFrameless: (frameless) => rpcCall<void>('window:setFrameless', { frameless }),
		};

		// Install the MessagePort-backed remote filesystem immediately so no IDE code
		// ever boots the Dusk kernel or touches OPFS in the isolated runner origin.
		setRemoteFsDelegate(createRemoteFsDelegate(rpcCall));
		registerPortalGuestFs(fsPromises);
		const ptyBridge: IdeHostPtyBridge = {
			spawn: async (opts) => {
				const res = await rpcCall<{ ptyId: number; pid: number; cwd: string }>('pty:spawn', {
					executable: opts.executable,
					args: opts.args,
					cwd: opts.cwd,
					cols: opts.cols,
					rows: opts.rows,
				});
				ptyListeners.set(res.ptyId, { onData: opts.onData, onExit: opts.onExit });
				const buffered = pendingPtyData.get(res.ptyId);
				if (buffered) {
					pendingPtyData.delete(res.ptyId);
					for (const chunk of buffered) {
						try {
							opts.onData(chunk);
						} catch {
							// Ignore listener errors.
						}
					}
				}
				const earlyExit = pendingPtyExit.get(res.ptyId);
				if (earlyExit !== undefined) {
					pendingPtyExit.delete(res.ptyId);
					ptyListeners.delete(res.ptyId);
					try {
						opts.onExit(earlyExit);
					} catch {
						// Ignore listener errors.
					}
				}
				return res;
			},
			write: (ptyId, data) => {
				const copy =
					data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
						? data.slice()
						: data.slice();
				rpcNotify('pty:write', { ptyId, data: copy });
			},
			resize: (ptyId, cols, rows, pixelWidth = 0, pixelHeight = 0) => {
				rpcNotify('pty:resize', { ptyId, cols, rows, pixelWidth, pixelHeight });
			},
			kill: (ptyId, signal) => {
				if (signal !== 'SIGINT') {
					ptyListeners.delete(ptyId);
					pendingPtyData.delete(ptyId);
					pendingPtyExit.delete(ptyId);
				}
				rpcNotify('pty:kill', { ptyId, ...(signal ? { signal } : {}) });
			},
		};

		const puterBridge: IdeHostPuterBridge = {
			chat: async (messagesOrPrompt, options) => {
				const hasChunkCb = typeof options?.onChunk === 'function';
				const streamId = hasChunkCb ? nextPuterStreamId++ : 0;
				if (hasChunkCb && options?.onChunk) {
					puterChunkListeners.set(streamId, options.onChunk);
				}
				try {
					return await rpcCall<string>('puter:chat', {
						messagesOrPrompt,
						streamId,
						options: {
							...(options?.model !== undefined ? { model: options.model } : {}),
							...(options?.stream !== undefined ? { stream: options.stream } : {}),
							...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
							...(options?.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
							...(options?.enableTools !== undefined ? { enableTools: options.enableTools } : {}),
							...(options?.cwd !== undefined ? { cwd: options.cwd } : {}),
						},
					});
				} finally {
					if (streamId > 0) {
						puterChunkListeners.delete(streamId);
					}
				}
			},
			listModels: (forceRefresh = false) =>
				rpcCall<unknown[]>('puter:listModels', { forceRefresh }),
		};

		window.__vibeosIdeHostBridge = {
			showMessageBox: (options) =>
				rpcCall<{ response: number; checkboxChecked: boolean }>('host:showMessageBox', { options }),
			showFileChooser: (options) =>
				rpcCall<{ canceled: boolean; filePaths: string[] }>('host:showFileChooser', { options }),
			execCommand: (command, cwd) =>
				rpcCall<{ stdout: string; stderr: string; exitCode: number }>('shell:exec', {
					command,
					cwd: cwd || '/home/user',
				}),
			pty: ptyBridge,
			puter: puterBridge,
			windowControl,
		};

		installRunnerDragRegionListener(windowControl);
		const adapterApi = createFullBleedDesktopApi(mountRoot, rpcCall, windowControl);

		void launchIdeInRunner(adapterApi, payload.appId, payload.options)
			.then(() => {
				status.launched = true;
				rebindShortcutGuard();
			})
			.catch((err) => {
				status.error = err instanceof Error ? err.message : String(err);
				console.error(`[ideRunnerClient] Failed to launch ${payload.appId}:`, err);
			});
	};

	window.addEventListener('message', onInitMessage);

	if (window.parent && window.parent !== window) {
		window.parent.postMessage(
			{
				type: 'vibeos-ide-runner-hello',
				sessionId,
				appId: appParam,
			},
			hostOrigin || '*'
		);
	}
}
