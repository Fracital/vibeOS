// Host-side Cross-Origin Site Isolation bridge for Electron IDEs.
// Launches each IDE inside an isolated origin iframe (Origin-Agent-Cluster: ?1)
// and bridges filesystem, window, terminal, browser, and portal RPCs over a MessagePort.
import { launchApplication } from '../dom/appRegistry';
import * as fsPromises from '../dom/fsPromises';
import { getKernel } from '../dom/kernel';
import { openShellTerminal } from '../dom/terminal';
import { assetUrl, type DesktopAPI, type DesktopWindow } from '../dom/types';
import {
	registerPortalDesktopApi,
	registerPortalGuestFs,
	showPortalFileChooser,
	showPortalMessageBox,
	type PortalMessageBoxOptions,
} from '../vgtk/platform/xdgPortal';
import type { PortalFileChooserOptions } from '../vgtk/platform/choosers';

export type IsolatedIdeAppId = 'vscode' | 'cursor' | 'opencode' | 'antigravity' | 'claude';

export interface IsolatedIdeOptions {
	title: string;
	icon?: string;
	width?: number;
	height?: number;
	minWidth?: number;
	minHeight?: number;
	backgroundColor?: string;
	frameless?: boolean;
	args?: readonly string[];
	folder?: string;
	file?: string;
}

export interface IdeRpcRequest {
	id: number;
	method: string;
	params?: Record<string, unknown>;
}

export interface IdeRpcResponse {
	id: number;
	result?: unknown;
	error?: {
		message: string;
		name?: string;
		code?: string;
	};
}

export interface IdeHostEvent {
	event: 'window-state-changed';
	maximized: boolean;
	focused: boolean;
}

export interface IdeRunnerInitPayload {
	type: 'vibeos-ide-runner-init';
	sessionId: string;
	appId: IsolatedIdeAppId;
	options: {
		args: string[];
		folder?: string;
		file?: string;
		icon?: string;
	};
	theme: {
		dark: boolean;
	};
}

declare global {
	interface Window {
		__vibeosIdeSandboxOrigin?: string;
	}
}

const DEFAULT_PROD_SANDBOX_ORIGIN = 'https://vibeos.yeetahyeetah.workers.dev';
const HELLO_TIMEOUT_MS = 6000;

let ideSessionSeq = 1;

function parseOrigin(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			return parsed.origin;
		}
	} catch {
		// Invalid URL override is ignored.
	}
	return null;
}

export function selectIdeSandboxOrigin(): string | null {
	if (typeof window === 'undefined' || typeof location === 'undefined') return null;
	const queryOverride = new URLSearchParams(location.search).get('ideSandboxOrigin');
	const parsedQuery = parseOrigin(queryOverride);
	if (parsedQuery) return parsedQuery;

	const globalOverride = parseOrigin(window.__vibeosIdeSandboxOrigin);
	if (globalOverride) return globalOverride;

	if (location.hostname === 'vibeos.fracit.al') {
		return DEFAULT_PROD_SANDBOX_ORIGIN;
	}
	return null;
}

function serializeError(err: unknown): { message: string; name?: string; code?: string } {
	if (err instanceof Error) {
		const withCode = err as Error & { code?: unknown };
		return {
			message: err.message,
			name: err.name,
			...(typeof withCode.code === 'string' ? { code: withCode.code } : {}),
		};
	}
	return { message: String(err) };
}

function openHostTerminal(api: DesktopAPI, cwd?: string): void {
	const targetCwd = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : '/home/user';
	void launchApplication('xfce4-terminal.desktop', [targetCwd])
		.then((launched) => {
			if (!launched) {
				openShellTerminal(api, targetCwd);
			}
		})
		.catch(() => {
			openShellTerminal(api, targetCwd);
		});
}

interface RemoteDragSession {
	startLeft: number;
	startTop: number;
	startWidth: number;
	startHeight: number;
	anchorDx: number;
	anchorDy: number;
	dragging: boolean;
}

interface HostWindowRpcState {
	dragSession: RemoteDragSession | null;
}

async function handleRpcMethod(
	api: DesktopAPI,
	desktopWin: DesktopWindow,
	rpcState: HostWindowRpcState,
	method: string,
	params: Record<string, unknown>
): Promise<{ result: unknown; transfer?: Transferable[] }> {
	switch (method) {
		case 'fs:stat': {
			const st = await fsPromises.stat(String(params.path));
			return { result: fsPromises.serializeStats(st) };
		}
		case 'fs:lstat': {
			const st = await fsPromises.lstat(String(params.path));
			return { result: fsPromises.serializeStats(st) };
		}
		case 'fs:readdir': {
			const opts = params.options as { withFileTypes?: boolean; recursive?: boolean } | undefined;
			if (opts?.withFileTypes) {
				const entries = await fsPromises.readdir(String(params.path), {
					withFileTypes: true,
					recursive: opts.recursive,
				});
				return { result: entries.map(fsPromises.serializeDirent) };
			}
			const names = await fsPromises.readdir(String(params.path), {
				withFileTypes: false,
				recursive: opts?.recursive,
			});
			return { result: names };
		}
		case 'fs:readFile': {
			const raw = await fsPromises.readFile(String(params.path));
			// Ensure the transferred ArrayBuffer matches the exact byte slice.
			const bytes =
				raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength
					? raw
					: raw.slice();
			return { result: bytes, transfer: [bytes.buffer] };
		}
		case 'fs:writeFile': {
			const data = params.data as Uint8Array;
			const opts = params.options as { flag?: string; mode?: number } | undefined;
			await fsPromises.writeFile(String(params.path), data, opts);
			return { result: null };
		}
		case 'fs:appendFile': {
			const data = params.data as Uint8Array;
			const opts = params.options as { flag?: string; mode?: number } | undefined;
			await fsPromises.appendFile(String(params.path), data, opts);
			return { result: null };
		}
		case 'fs:mkdir': {
			const opts = params.options as { recursive?: boolean } | undefined;
			await fsPromises.mkdir(String(params.path), opts);
			return { result: null };
		}
		case 'fs:rm': {
			const opts = params.options as { recursive?: boolean; force?: boolean } | undefined;
			await fsPromises.rm(String(params.path), opts);
			return { result: null };
		}
		case 'fs:unlink': {
			await fsPromises.unlink(String(params.path));
			return { result: null };
		}
		case 'fs:rmdir': {
			const opts = params.options as { recursive?: boolean } | undefined;
			await fsPromises.rmdir(String(params.path), opts);
			return { result: null };
		}
		case 'fs:rename': {
			await fsPromises.rename(String(params.from), String(params.to));
			return { result: null };
		}
		case 'fs:realpath': {
			return { result: await fsPromises.realpath(String(params.path)) };
		}
		case 'fs:readlink': {
			return { result: await fsPromises.readlink(String(params.path)) };
		}
		case 'fs:symlink': {
			await fsPromises.symlink(String(params.target), String(params.path));
			return { result: null };
		}
		case 'fs:chmod': {
			await fsPromises.chmod(String(params.path), Number(params.mode));
			return { result: null };
		}
		case 'fs:access': {
			const mode = typeof params.mode === 'number' ? params.mode : undefined;
			await fsPromises.access(String(params.path), mode);
			return { result: null };
		}
		case 'fs:copyFile': {
			const mode = typeof params.mode === 'number' ? params.mode : undefined;
			await fsPromises.copyFile(String(params.from), String(params.to), mode);
			return { result: null };
		}
		case 'fs:truncate': {
			const length = typeof params.length === 'number' ? params.length : undefined;
			await fsPromises.truncate(String(params.path), length);
			return { result: null };
		}

		case 'shell:exec': {
			const command = typeof params.command === 'string' ? params.command : '';
			const cwd =
				typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : '/home/user';
			const kernel = await getKernel();
			const res = await kernel.exec(command, { cwd });
			return {
				result: {
					stdout: res.stdout,
					stderr: res.stderr,
					exitCode: res.exitCode,
				},
			};
		}

		case 'window:setTitle': {
			const nextTitle = typeof params.title === 'string' ? params.title.trim() : '';
			if (nextTitle) desktopWin.setTitle(nextTitle);
			return { result: null };
		}
		case 'window:setIcon': {
			const nextIcon = typeof params.icon === 'string' ? params.icon.trim() : '';
			if (nextIcon) desktopWin.setIcon(nextIcon);
			return { result: null };
		}
		case 'window:focus': {
			desktopWin.focus();
			return { result: null };
		}
		case 'window:close': {
			desktopWin.close();
			return { result: null };
		}
		case 'window:minimize': {
			desktopWin.minimize();
			return { result: null };
		}
		case 'window:maximize': {
			if (!desktopWin.isMaximized()) desktopWin.toggleMaximize();
			return { result: null };
		}
		case 'window:unmaximize': {
			if (desktopWin.isMaximized()) desktopWin.toggleMaximize();
			return { result: null };
		}
		case 'window:toggleMaximize': {
			desktopWin.toggleMaximize();
			return { result: desktopWin.isMaximized() };
		}
		case 'window:isMaximized': {
			return { result: desktopWin.isMaximized() };
		}
		case 'window:dragStart': {
			desktopWin.focus();
			rpcState.dragSession = {
				startLeft: desktopWin.element.offsetLeft,
				startTop: desktopWin.element.offsetTop,
				startWidth: desktopWin.element.offsetWidth,
				startHeight: desktopWin.element.offsetHeight,
				anchorDx: 0,
				anchorDy: 0,
				dragging: false,
			};
			return { result: null };
		}
		case 'window:dragMove': {
			const drag = rpcState.dragSession;
			if (!drag) return { result: null };
			const dx = typeof params.dx === 'number' && Number.isFinite(params.dx) ? params.dx : 0;
			const dy = typeof params.dy === 'number' && Number.isFinite(params.dy) ? params.dy : 0;
			if (!drag.dragging) {
				if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return { result: null };
				drag.dragging = true;
				if (desktopWin.isMaximized()) {
					desktopWin.toggleMaximize();
					drag.startLeft = desktopWin.element.offsetLeft;
					drag.startTop = desktopWin.element.offsetTop;
					drag.startWidth = desktopWin.element.offsetWidth;
					drag.startHeight = desktopWin.element.offsetHeight;
					drag.anchorDx = dx;
					drag.anchorDy = dy;
				}
			}
			const nextX = drag.startLeft + (dx - drag.anchorDx);
			const nextY = drag.startTop + (dy - drag.anchorDy);
			desktopWin.setBounds(nextX, nextY, drag.startWidth, drag.startHeight);
			return { result: null };
		}
		case 'window:dragEnd': {
			rpcState.dragSession = null;
			return { result: null };
		}
		case 'window:titlebarDblClick': {
			desktopWin.toggleMaximize();
			return { result: desktopWin.isMaximized() };
		}
		case 'window:moveBy': {
			const dx = typeof params.dx === 'number' && Number.isFinite(params.dx) ? params.dx : 0;
			const dy = typeof params.dy === 'number' && Number.isFinite(params.dy) ? params.dy : 0;
			if (typeof desktopWin.moveBy === 'function') {
				desktopWin.moveBy(dx, dy);
			} else if (!desktopWin.isMaximized()) {
				desktopWin.setBounds(
					desktopWin.element.offsetLeft + dx,
					desktopWin.element.offsetTop + dy,
					desktopWin.element.offsetWidth,
					desktopWin.element.offsetHeight
				);
			}
			return { result: null };
		}
		case 'window:setBounds': {
			const x = typeof params.x === 'number' && Number.isFinite(params.x) ? params.x : desktopWin.element.offsetLeft;
			const y = typeof params.y === 'number' && Number.isFinite(params.y) ? params.y : desktopWin.element.offsetTop;
			const width = typeof params.width === 'number' && Number.isFinite(params.width) ? params.width : desktopWin.element.offsetWidth;
			const height = typeof params.height === 'number' && Number.isFinite(params.height) ? params.height : desktopWin.element.offsetHeight;
			desktopWin.setBounds(x, y, width, height);
			return { result: null };
		}
		case 'window:setFrameless': {
			const next = Boolean(params.frameless);
			desktopWin.element.classList.toggle('vo-window-chrome', next);
			desktopWin.element.classList.toggle('vo-window-frameless', next);
			return { result: null };
		}

		case 'host:openExternal': {
			const url = typeof params.url === 'string' ? params.url : '';
			if (url) {
				if (typeof api.openBrowser === 'function') {
					api.openBrowser(url);
				} else {
					api.openWebApp(url, url);
				}
			}
			return { result: null };
		}
		case 'host:openWebApp': {
			const title = typeof params.title === 'string' ? params.title : 'Web App';
			const url = typeof params.url === 'string' ? params.url : '';
			const icon = typeof params.icon === 'string' ? params.icon : undefined;
			const width = typeof params.width === 'number' ? params.width : undefined;
			const height = typeof params.height === 'number' ? params.height : undefined;
			if (url) {
				api.openWebApp(title, url, icon, width, height);
			}
			return { result: null };
		}
		case 'host:openTerminal': {
			const cwd = typeof params.cwd === 'string' ? params.cwd : undefined;
			openHostTerminal(api, cwd);
			return { result: null };
		}
		case 'host:showMessageBox': {
			registerPortalDesktopApi(api);
			registerPortalGuestFs(fsPromises);
			const opts = (params.options ?? { message: '' }) as PortalMessageBoxOptions;
			return { result: await showPortalMessageBox(opts) };
		}
		case 'host:showFileChooser': {
			registerPortalDesktopApi(api);
			registerPortalGuestFs(fsPromises);
			const opts = (params.options ?? {}) as Partial<PortalFileChooserOptions>;
			return { result: await showPortalFileChooser(opts) };
		}
		default:
			throw new Error(`Unknown IDE sandbox RPC method: ${method}`);
	}
}

export function launchIsolatedIde(
	api: DesktopAPI,
	appId: IsolatedIdeAppId,
	options: IsolatedIdeOptions,
	fallbackLocalLaunch: (api: DesktopAPI) => void | Promise<unknown>
): DesktopWindow | void {
	const sandboxOrigin = selectIdeSandboxOrigin();
	if (!sandboxOrigin) {
		void fallbackLocalLaunch(api);
		return;
	}

	const sessionId = `${appId}-${Date.now().toString(36)}-${ideSessionSeq++}`;
	const resolvedIcon = options.icon ? assetUrl(options.icon) : undefined;
	const bg = options.backgroundColor || '#1e1e1e';

	const iframeUrl = new URL('/', sandboxOrigin);
	iframeUrl.searchParams.set('vibeos_ide_runner', '1');
	iframeUrl.searchParams.set('app', appId);
	iframeUrl.searchParams.set('session', sessionId);
	iframeUrl.searchParams.set('hostOrigin', location.origin);

	const desktopWindow = api.openWindow({
		title: options.title,
		appId,
		icon: resolvedIcon,
		width: options.width ?? 1160,
		height: options.height ?? 740,
		minWidth: options.minWidth ?? 540,
		minHeight: options.minHeight ?? 380,
		position: 'center',
		resizable: true,
		...(options.frameless ? { frameless: true } : {}),
		render: (win) => {
			win.content.style.overflow = 'hidden';
			win.content.style.position = 'relative';
			win.content.style.background = bg;
			if (options.frameless) {
				win.element.style.background = bg;
			}

			const iframe = document.createElement('iframe');
			iframe.className = 'vo-ide-sandbox-frame';
			iframe.dataset.ideApp = appId;
			iframe.dataset.ideSession = sessionId;
			iframe.style.cssText = `position:absolute;inset:0;width:100%;height:100%;border:0;display:block;background:${bg};`;
			iframe.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');

			const channel = new MessageChannel();
			const rpcState: HostWindowRpcState = { dragSession: null };
			let stopStateWatch: (() => void) | null = null;
			let closed = false;
			let connected = false;
			let helloTimer = 0;

			const cleanup = (): void => {
				if (closed) return;
				closed = true;
				rpcState.dragSession = null;
				if (stopStateWatch) {
					stopStateWatch();
					stopStateWatch = null;
				}
				if (helloTimer) {
					window.clearTimeout(helloTimer);
					helloTimer = 0;
				}
				window.removeEventListener('message', onHelloMessage);
				channel.port1.onmessage = null;
				try {
					channel.port1.close();
				} catch {
					// Ignore already-closed port.
				}
			};

			const onPortMessage = (event: MessageEvent<IdeRpcRequest>): void => {
				if (closed) return;
				const msg = event.data;
				if (!msg || typeof msg.id !== 'number' || typeof msg.method !== 'string') return;
				const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
				const fireAndForget = msg.id === 0;
				void handleRpcMethod(api, win, rpcState, msg.method, params)
					.then(({ result, transfer }) => {
						if (closed || fireAndForget) return;
						const response: IdeRpcResponse = { id: msg.id, result };
						if (transfer && transfer.length > 0) {
							channel.port1.postMessage(response, transfer);
						} else {
							channel.port1.postMessage(response);
						}
					})
					.catch((err) => {
						if (closed || fireAndForget) return;
						const response: IdeRpcResponse = {
							id: msg.id,
							error: serializeError(err),
						};
						channel.port1.postMessage(response);
					});
			};

			const pushWindowState = (maximized: boolean, focused: boolean): void => {
				if (closed || !connected) return;
				const payload: IdeHostEvent = {
					event: 'window-state-changed',
					maximized,
					focused,
				};
				try {
					channel.port1.postMessage(payload);
				} catch {
					// Ignore closed port.
				}
			};

			const onHelloMessage = (event: MessageEvent): void => {
				if (closed || connected) return;
				if (event.origin !== sandboxOrigin) return;
				if (event.source !== iframe.contentWindow) return;
				const data = event.data as { type?: unknown; sessionId?: unknown } | null;
				if (!data || data.type !== 'vibeos-ide-runner-hello' || data.sessionId !== sessionId) return;

				connected = true;
				if (helloTimer) {
					window.clearTimeout(helloTimer);
					helloTimer = 0;
				}
				window.removeEventListener('message', onHelloMessage);

				channel.port1.onmessage = onPortMessage;
				channel.port1.start();

				if (typeof win.onStateChange === 'function') {
					stopStateWatch = win.onStateChange(({ maximized, focused }) => {
						pushWindowState(maximized, focused);
					});
				}

				const initPayload: IdeRunnerInitPayload = {
					type: 'vibeos-ide-runner-init',
					sessionId,
					appId,
					options: {
						args: options.args ? [...options.args] : [],
						...(options.folder ? { folder: options.folder } : {}),
						...(options.file ? { file: options.file } : {}),
						...(options.icon ? { icon: options.icon } : {}),
					},
					theme: {
						dark: true,
					},
				};
				iframe.contentWindow?.postMessage(initPayload, sandboxOrigin, [channel.port2]);
				pushWindowState(win.isMaximized(), win.isFocused?.() ?? true);
			};

			window.addEventListener('message', onHelloMessage);

			helloTimer = window.setTimeout(() => {
				if (closed || connected) return;
				console.warn(
					`[ideSandbox] Isolated ${appId} runner at ${sandboxOrigin} did not respond within ${HELLO_TIMEOUT_MS}ms; falling back to in-process launch.`
				);
				cleanup();
				iframe.remove();
				win.close();
				void fallbackLocalLaunch(api);
			}, HELLO_TIMEOUT_MS);

			iframe.src = iframeUrl.toString();
			win.content.appendChild(iframe);

			return cleanup;
		},
	});

	return desktopWindow;
}
