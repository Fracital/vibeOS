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
	IdeRpcRequest,
	IdeRpcResponse,
	IdeRunnerInitPayload,
	IsolatedIdeAppId,
} from './ideSandboxBridge';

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

declare global {
	interface Window {
		__vibeosIdeRunnerStatus?: IdeRunnerStatus;
		__vibeosIdeHostBridge?: {
			showMessageBox: (options: Record<string, unknown>) => Promise<{ response: number; checkboxChecked: boolean }>;
			showFileChooser: (options: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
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

function createFullBleedDesktopApi(root: HTMLElement, rpcCall: RpcCall): DesktopAPI {
	let windowCount = 0;

	const openWindow = (spec: WindowSpec): DesktopWindow => {
		const isPrimary = windowCount === 0;
		const zIndex = 10 + windowCount++;

		const container = document.createElement('div');
		container.className = 'vo-ide-runner-window';
		container.style.cssText =
			`position:absolute;inset:0;width:100%;height:100%;overflow:hidden;z-index:${zIndex};`;

		const controls = document.createElement('div');
		let maximized = false;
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
				void rpcCall('window:focus', {}).catch(() => {});
			},
			minimize: () => {
				if (closed) return;
				void rpcCall('window:minimize', {}).catch(() => {});
			},
			toggleMaximize: () => {
				if (closed) return;
				maximized = !maximized;
				void rpcCall('window:toggleMaximize', {}).catch(() => {});
			},
			isMaximized: () => maximized,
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
						void rpcCall('window:close', {}).catch(() => {});
					}
				}
			},
			setBounds: () => {},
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
	const onBubbleKeyDown = (event: KeyboardEvent): void => {
		if (!event.defaultPrevented && shouldPreventBrowserShortcut(event)) {
			event.preventDefault();
		}
	};
	const bindLast = (): void => {
		window.removeEventListener('keydown', onBubbleKeyDown, false);
		window.addEventListener('keydown', onBubbleKeyDown, false);
	};
	bindLast();
	return bindLast;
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
		const pending = new Map<
			number,
			{ resolve: (value: unknown) => void; reject: (reason?: unknown) => void }
		>();

		port.onmessage = (portEvent: MessageEvent<IdeRpcResponse>) => {
			const msg = portEvent.data;
			if (!msg || typeof msg.id !== 'number') return;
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

		// Install the MessagePort-backed remote filesystem immediately so no IDE code
		// ever boots the Dusk kernel or touches OPFS in the isolated runner origin.
		setRemoteFsDelegate(createRemoteFsDelegate(rpcCall));
		registerPortalGuestFs(fsPromises);
		window.__vibeosIdeHostBridge = {
			showMessageBox: (options) =>
				rpcCall<{ response: number; checkboxChecked: boolean }>('host:showMessageBox', { options }),
			showFileChooser: (options) =>
				rpcCall<{ canceled: boolean; filePaths: string[] }>('host:showFileChooser', { options }),
		};

		const adapterApi = createFullBleedDesktopApi(mountRoot, rpcCall);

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
